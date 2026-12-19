use std::{
    env,
    ffi::c_void,
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::PathBuf,
    ptr,
    time::{Duration, Instant},
};
use windows::{
    core::{s, w, HRESULT, PCWSTR},
    Win32::{
        Foundation::{FreeLibrary, ERROR_SERVICE_DOES_NOT_EXIST, HMODULE, NO_ERROR},
        System::{
            LibraryLoader::{
                GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            },
            Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6464KEY},
            Services::{
                CloseServiceHandle, OpenSCManagerW, OpenServiceW, SC_MANAGER_CONNECT,
                SERVICE_QUERY_STATUS,
            },
        },
        UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
    },
};

// PresentMonAPI2's C ABI. The loaded middleware belongs to the installed service.
const DISPLAYED_FPS: i32 = 11;
const AVERAGE: i32 = 1;
const SUCCESS: i32 = 0;
const INVALID_PID: i32 = 6;
const ALREADY_TRACKING: i32 = 7;
type Handle = *mut c_void;

#[repr(C)]
#[derive(Default)]
struct ApiVersion {
    major: u16,
    minor: u16,
    patch: u16,
    tag: [u8; 22],
    hash: [u8; 8],
    config: [u8; 4],
}

#[repr(C)]
struct QueryElement {
    metric: i32,
    stat: i32,
    device_id: u32,
    array_index: u32,
    data_offset: u64,
    data_size: u64,
}

struct Module(HMODULE);

fn check_service_registration() -> Result<(), FpsStatus> {
    unsafe {
        let manager = OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT)
            .map_err(|_| FpsStatus::Unavailable)?;
        let service = OpenServiceW(manager, w!("PresentMonSharedService"), SERVICE_QUERY_STATUS);
        let _ = CloseServiceHandle(manager);
        match service {
            Ok(service) => {
                let _ = CloseServiceHandle(service);
                Ok(())
            }
            Err(error) if error.code() == HRESULT::from_win32(ERROR_SERVICE_DOES_NOT_EXIST.0) => {
                Err(FpsStatus::Missing)
            }
            Err(_) => Err(FpsStatus::Unavailable),
        }
    }
}

fn middleware_path() -> Option<PathBuf> {
    let mut path = [0_u16; 1024];
    let mut size = std::mem::size_of_val(&path) as u32;
    if unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!("SOFTWARE\\INTEL\\PresentMon\\Service"),
            w!("sharedMiddlewarePath"),
            RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY,
            None,
            Some(path.as_mut_ptr().cast()),
            Some(&mut size),
        )
    } == NO_ERROR
    {
        let end = path.iter().position(|&unit| unit == 0)?;
        let path = PathBuf::from(std::ffi::OsString::from_wide(&path[..end]));
        if path.is_absolute()
            && path
                .file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case("PresentMonAPI2.dll"))
            && path.is_file()
        {
            return Some(path);
        }
    }
    let intel = PathBuf::from(env::var_os("ProgramW6432").or_else(|| env::var_os("ProgramFiles"))?)
        .join("Intel");
    if !intel.is_absolute() {
        return None;
    }
    [
        "PresentMonSharedService",
        "PresentMon/Service",
        "PresentMon",
    ]
    .into_iter()
    .map(|folder| intel.join(folder).join("PresentMonAPI2.dll"))
    .find(|path| path.is_file())
}

impl Drop for Module {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = FreeLibrary(self.0);
            }
        }
    }
}

struct PresentMonApi {
    open: unsafe extern "C" fn(*mut Handle) -> i32,
    close: unsafe extern "C" fn(Handle) -> i32,
    track: unsafe extern "C" fn(Handle, u32) -> i32,
    stop: unsafe extern "C" fn(Handle, u32) -> i32,
    register: unsafe extern "C" fn(Handle, *mut Handle, *mut QueryElement, u64, f64, f64) -> i32,
    free: unsafe extern "C" fn(Handle) -> i32,
    poll: unsafe extern "C" fn(Handle, u32, *mut u8, *mut u32) -> i32,
    _module: Module,
}

impl PresentMonApi {
    fn load() -> Result<Self, FpsStatus> {
        check_service_registration()?;
        let path = middleware_path().ok_or(FpsStatus::Unavailable)?;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let module = Module(
            unsafe {
                LoadLibraryExW(
                    PCWSTR(wide.as_ptr()),
                    None,
                    LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
                )
            }
            .map_err(|_| FpsStatus::Unavailable)?,
        );
        macro_rules! symbol {
            ($name:literal) => {
                unsafe {
                    std::mem::transmute(
                        GetProcAddress(module.0, s!($name)).ok_or(FpsStatus::Unavailable)?,
                    )
                }
            };
        }
        let get_version: unsafe extern "C" fn(*mut ApiVersion) -> i32 = symbol!("pmGetApiVersion");
        let mut version = ApiVersion::default();
        if unsafe { get_version(&mut version) } != SUCCESS || version.major != 3 {
            return Err(FpsStatus::Unavailable);
        }
        Ok(Self {
            open: symbol!("pmOpenSession"),
            close: symbol!("pmCloseSession"),
            track: symbol!("pmStartTrackingProcess"),
            stop: symbol!("pmStopTrackingProcess"),
            register: symbol!("pmRegisterDynamicQuery"),
            free: symbol!("pmFreeDynamicQuery"),
            poll: symbol!("pmPollDynamicQuery"),
            _module: module,
        })
    }
}

struct Session {
    api: PresentMonApi,
    session: usize,
    query: usize,
    offset: usize,
    target: Option<u32>,
}

#[repr(align(16))]
struct FpsBuffer([u8; 256]);

impl Session {
    fn open() -> Result<Self, FpsStatus> {
        Self::connect(PresentMonApi::load()?)
    }

    fn connect(api: PresentMonApi) -> Result<Self, FpsStatus> {
        let mut session = ptr::null_mut();
        if unsafe { (api.open)(&mut session) } != SUCCESS || session.is_null() {
            return Err(FpsStatus::Unavailable);
        }
        let mut connection = Self {
            api,
            session: session as usize,
            query: 0,
            offset: 0,
            target: None,
        };
        let mut element = QueryElement {
            metric: DISPLAYED_FPS,
            stat: AVERAGE,
            device_id: 0,
            array_index: 0,
            data_offset: 0,
            data_size: 0,
        };
        let mut query = ptr::null_mut();
        if unsafe { (connection.api.register)(session, &mut query, &mut element, 1, 1000.0, 200.0) }
            != SUCCESS
            || query.is_null()
        {
            return Err(FpsStatus::Unavailable);
        }
        connection.query = query as usize;
        // A single double metric is stored within the aligned buffer below.
        if element.data_size != 8 || element.data_offset > 248 {
            return Err(FpsStatus::Unavailable);
        }
        connection.offset = element.data_offset as usize;
        Ok(connection)
    }

    fn sample(&mut self, pid: u32) -> Result<Option<f64>, FpsStatus> {
        if self.target != Some(pid) {
            if let Some(old) = self.target.take() {
                unsafe {
                    (self.api.stop)(self.session as Handle, old);
                }
            }
            match unsafe { (self.api.track)(self.session as Handle, pid) } {
                SUCCESS | ALREADY_TRACKING => self.target = Some(pid),
                INVALID_PID => return Err(FpsStatus::NoData),
                _ => return Err(FpsStatus::Unavailable),
            }
        }
        // The SDK returns at most the requested number of swap chains.
        let mut blob = FpsBuffer([0; 256]);
        let mut count = 1;
        let status =
            unsafe { (self.api.poll)(self.query as Handle, pid, blob.0.as_mut_ptr(), &mut count) };
        if status != SUCCESS {
            return Err(FpsStatus::Unavailable);
        }
        let fps = f64::from_le_bytes(blob.0[self.offset..self.offset + 8].try_into().unwrap());
        Ok((count == 1 && fps.is_finite() && fps > 0.0).then_some(fps))
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        unsafe {
            if let Some(pid) = self.target {
                (self.api.stop)(self.session as Handle, pid);
            }
            if self.query != 0 {
                (self.api.free)(self.query as Handle);
            }
            (self.api.close)(self.session as Handle);
        }
    }
}

#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum FpsStatus {
    Ready,
    Missing,
    Unavailable,
    NoData,
}

#[derive(serde::Serialize)]
pub struct FpsReading {
    pub target: Option<u32>,
    pub value: Option<f64>,
    status: FpsStatus,
}

#[derive(Default)]
pub struct FpsSampler {
    session: Option<Session>,
    retry: Option<(Instant, FpsStatus)>,
}

impl FpsSampler {
    pub fn sample(&mut self) -> FpsReading {
        let window = unsafe { GetForegroundWindow() };
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(window, Some(&mut pid));
        }
        let target = (pid != 0 && pid != std::process::id()).then_some(pid);
        let result = self.read(target);
        match result {
            Ok(value) => FpsReading {
                target,
                value,
                status: if value.is_some() {
                    FpsStatus::Ready
                } else {
                    FpsStatus::NoData
                },
            },
            Err(status) => FpsReading {
                target,
                value: None,
                status,
            },
        }
    }

    fn read(&mut self, target: Option<u32>) -> Result<Option<f64>, FpsStatus> {
        if let Some((until, status)) = self.retry {
            if Instant::now() < until {
                return Err(status);
            }
            self.retry = None;
        }
        let result = match (target, self.session.as_mut()) {
            (Some(pid), Some(session)) => session.sample(pid),
            (Some(pid), None) => Session::open().and_then(|mut session| {
                let result = session.sample(pid);
                self.session = Some(session);
                result
            }),
            (None, session) => {
                let result = if session.is_some() {
                    Ok(None)
                } else {
                    check_service_registration().map(|()| None)
                };
                self.session = None;
                result
            }
        };
        if let Err(status @ (FpsStatus::Missing | FpsStatus::Unavailable)) = result {
            self.session = None;
            self.retry = Some((Instant::now() + Duration::from_secs(10), status));
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    unsafe extern "C" fn open(out: *mut Handle) -> i32 {
        *out = ptr::dangling_mut();
        SUCCESS
    }

    unsafe extern "C" fn close(_: Handle) -> i32 {
        SUCCESS
    }
    unsafe extern "C" fn tracking(_: Handle, _: u32) -> i32 {
        SUCCESS
    }

    unsafe extern "C" fn register(
        _: Handle,
        query: *mut Handle,
        element: *mut QueryElement,
        length: u64,
        _: f64,
        _: f64,
    ) -> i32 {
        if length != 1 || (*element).metric != DISPLAYED_FPS || (*element).stat != AVERAGE {
            return 2;
        }
        *query = ptr::dangling_mut();
        (*element).data_offset = 8;
        (*element).data_size = 8;
        SUCCESS
    }

    unsafe extern "C" fn poll(_: Handle, pid: u32, data: *mut u8, count: *mut u32) -> i32 {
        if *count != 1 {
            return 2;
        }
        let fps = if pid == 1 { 144.0_f64 } else { f64::NAN };
        ptr::copy_nonoverlapping(fps.to_le_bytes().as_ptr(), data.add(8), 8);
        SUCCESS
    }

    #[test]
    fn decodes_displayed_fps_and_discards_invalid_samples() {
        let mut session = Session::connect(PresentMonApi {
            open,
            close,
            track: tracking,
            stop: tracking,
            register,
            free: close,
            poll,
            _module: Module(HMODULE::default()),
        })
        .unwrap();
        assert_eq!(session.sample(1).unwrap(), Some(144.0));
        assert_eq!(session.sample(2).unwrap(), None);
    }
}
