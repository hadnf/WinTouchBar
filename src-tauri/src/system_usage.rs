use std::{
    collections::HashMap,
    mem::size_of,
    sync::Mutex,
    time::{Duration, Instant},
};
use windows::core::{w, PCWSTR};
use windows::Win32::{
    Foundation::FILETIME,
    Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_DESC1, DXGI_ADAPTER_FLAG_SOFTWARE,
        DXGI_ERROR_NOT_FOUND,
    },
    System::{
        Performance::{
            PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
            PdhGetFormattedCounterArrayW, PdhOpenQueryW, PDH_CSTATUS_NEW_DATA,
            PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_MORE_DATA,
        },
        SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
        Threading::GetSystemTimes,
    },
};

#[derive(Default)]
struct UsageSampler {
    cpu: Option<(Instant, CpuTimes)>,
    gpu: Option<GpuQuery>,
    last_gpu_sample: Option<Instant>,
    adapters: Vec<GpuAdapter>,
}

#[derive(serde::Serialize)]
pub struct SystemUsage {
    cpu: Option<u32>,
    gpus: HashMap<String, u32>,
    default_gpu: Option<String>,
    first_gpu: Option<String>,
    memory: Option<u32>,
}

#[derive(serde::Serialize)]
pub struct GpuAdapter {
    id: String,
    name: String,
    #[serde(skip)]
    luid: (u32, u32),
}

fn gpu_adapters() -> windows::core::Result<Vec<GpuAdapter>> {
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1()? };
    let mut adapters = Vec::new();
    for index in 0.. {
        let adapter = match unsafe { factory.EnumAdapters1(index) } {
            Ok(adapter) => adapter,
            Err(error) if error.code() == DXGI_ERROR_NOT_FOUND => break,
            Err(error) => return Err(error),
        };
        let mut desc = DXGI_ADAPTER_DESC1::default();
        unsafe { adapter.GetDesc1(&mut desc)? };
        if desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
            continue;
        }
        let end = desc
            .Description
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(desc.Description.len());
        adapters.push(GpuAdapter {
            id: format!(
                "{:04x}:{:04x}:{:08x}:{:02x}",
                desc.VendorId, desc.DeviceId, desc.SubSysId, desc.Revision
            ),
            name: String::from_utf16_lossy(&desc.Description[..end]),
            luid: (desc.AdapterLuid.HighPart as u32, desc.AdapterLuid.LowPart),
        });
    }
    let mut counts = HashMap::new();
    for adapter in &adapters {
        *counts.entry(adapter.id.clone()).or_insert(0) += 1;
    }
    for adapter in &mut adapters {
        if counts[&adapter.id] > 1 {
            let (high, low) = adapter.luid;
            adapter.id = format!("{}:{high:x}:{low:x}", adapter.id);
            adapter.name = format!("{} ({high:x}:{low:x})", adapter.name);
        }
    }
    Ok(adapters)
}

#[tauri::command]
pub async fn list_usage_gpus() -> Result<Vec<GpuAdapter>, String> {
    tauri::async_runtime::spawn_blocking(|| gpu_adapters().map_err(|error| error.to_string()))
        .await
        .map_err(|error| error.to_string())?
}

#[derive(Clone, Copy)]
struct CpuTimes {
    idle: u64,
    total: u64,
}

fn cpu_times() -> Option<CpuTimes> {
    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)) }.ok()?;
    let ticks =
        |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    Some(CpuTimes {
        idle: ticks(idle),
        total: ticks(kernel) + ticks(user),
    })
}

fn cpu_usage(previous: CpuTimes, current: CpuTimes) -> Option<u32> {
    let elapsed = current.total.checked_sub(previous.total)?;
    let idle = current.idle.checked_sub(previous.idle)?;
    (elapsed > 0)
        .then(|| ((elapsed.saturating_sub(idle) as f64 / elapsed as f64) * 100.0).round() as u32)
}

fn memory_usage() -> Option<u32> {
    let mut memory = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    unsafe { GlobalMemoryStatusEx(&mut memory) }.ok()?;
    Some(memory.dwMemoryLoad)
}

struct GpuQuery {
    query: isize,
    counter: isize,
    buffer: Vec<u64>,
}

impl GpuQuery {
    fn open() -> Option<Self> {
        let mut query = 0;
        if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &mut query) } != 0 {
            return None;
        }
        let mut reader = Self {
            query,
            counter: 0,
            buffer: Vec::new(),
        };
        let path = w!(r"\GPU Engine(*)\Utilization Percentage");
        (unsafe { PdhAddEnglishCounterW(query, path, 0, &mut reader.counter) } == 0)
            .then_some(reader)
    }

    fn sample(&mut self) -> Option<HashMap<(u32, u32), u32>> {
        if unsafe { PdhCollectQueryData(self.query) } != 0 {
            return None;
        }
        let mut bytes = (self.buffer.len() * size_of::<u64>()) as u32;
        let mut count = 0;
        for _ in 0..3 {
            let buffer = (!self.buffer.is_empty()).then(|| {
                self.buffer
                    .as_mut_ptr()
                    .cast::<PDH_FMT_COUNTERVALUE_ITEM_W>()
            });
            let result = unsafe {
                PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_DOUBLE,
                    &mut bytes,
                    &mut count,
                    buffer,
                )
            };
            match result {
                PDH_MORE_DATA if bytes <= 16 * 1024 * 1024 => {
                    self.buffer
                        .resize((bytes as usize).div_ceil(size_of::<u64>()), 0);
                    bytes = (self.buffer.len() * size_of::<u64>()) as u32;
                }
                0 if count > 0
                    && count as usize
                        <= self.buffer.len() * size_of::<u64>()
                            / size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>() =>
                {
                    let items = unsafe {
                        std::slice::from_raw_parts(self.buffer.as_ptr().cast(), count as usize)
                    };
                    return busiest_engine(items);
                }
                _ => return None,
            }
        }
        None
    }
}

impl Drop for GpuQuery {
    fn drop(&mut self) {
        unsafe { PdhCloseQuery(self.query) };
    }
}

fn busiest_engine(items: &[PDH_FMT_COUNTERVALUE_ITEM_W]) -> Option<HashMap<(u32, u32), u32>> {
    // PDH reports a separate instance for each process using the same engine.
    // Sum those instances together, then take the busiest engine on each GPU.
    let mut engines = HashMap::new();
    for item in items {
        if !matches!(
            item.FmtValue.CStatus,
            PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA
        ) || item.szName.is_null()
        {
            continue;
        }
        let value = unsafe { item.FmtValue.Anonymous.doubleValue };
        if !value.is_finite() || value < 0.0 {
            continue;
        }
        let name = unsafe { item.szName.to_string() }.ok();
        if let Some((_, engine)) = name.as_deref().and_then(|name| name.split_once("_luid_")) {
            let mut parts = engine.splitn(3, '_');
            let parse = |part: &str| u32::from_str_radix(part.trim_start_matches("0x"), 16).ok();
            if let (Some(high), Some(low), Some(engine)) = (
                parts.next().and_then(parse),
                parts.next().and_then(parse),
                parts.next(),
            ) {
                let engine = engine.split('#').next().unwrap_or(engine);
                *engines
                    .entry(((high, low), engine.to_owned()))
                    .or_insert(0.0) += value;
            }
        }
    }
    let mut gpus = HashMap::new();
    for ((luid, _), value) in engines {
        let percent = f64::clamp(value, 0.0, 100.0).round() as u32;
        gpus.entry(luid)
            .and_modify(|peak: &mut u32| *peak = (*peak).max(percent))
            .or_insert(percent);
    }
    Some(gpus)
}

#[tauri::command]
pub async fn get_system_usage(cpu: bool, gpu: bool, memory: bool) -> Result<SystemUsage, String> {
    static SAMPLER: Mutex<UsageSampler> = Mutex::new(UsageSampler {
        cpu: None,
        gpu: None,
        last_gpu_sample: None,
        adapters: Vec::new(),
    });
    tauri::async_runtime::spawn_blocking(move || {
        let mut sampler = SAMPLER.lock().map_err(|error| error.to_string())?;
        let now = Instant::now();
        let cpu = if cpu {
            cpu_times().and_then(|current| {
                let (last, previous) = sampler.cpu.replace((now, current))?;
                (now.duration_since(last) <= Duration::from_secs(5))
                    .then(|| cpu_usage(previous, current))
                    .flatten()
            })
        } else {
            sampler.cpu = None;
            None
        };
        let gpus = if gpu {
            if sampler
                .last_gpu_sample
                .is_none_or(|last| now.duration_since(last) > Duration::from_secs(5))
            {
                sampler.gpu = GpuQuery::open();
                sampler.adapters = gpu_adapters().unwrap_or_default();
            }
            sampler.last_gpu_sample = Some(now);
            let sampled = sampler
                .gpu
                .as_mut()
                .and_then(GpuQuery::sample)
                .unwrap_or_default();
            sampler
                .adapters
                .iter()
                .filter_map(|adapter| {
                    sampled
                        .get(&adapter.luid)
                        .map(|&value| (adapter.id.clone(), value))
                })
                .collect()
        } else {
            sampler.gpu = None;
            sampler.last_gpu_sample = None;
            sampler.adapters.clear();
            HashMap::new()
        };
        Ok(SystemUsage {
            cpu,
            gpus,
            default_gpu: (sampler.adapters.len() == 1).then(|| sampler.adapters[0].id.clone()),
            first_gpu: sampler.adapters.first().map(|adapter| adapter.id.clone()),
            memory: memory.then(memory_usage).flatten(),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_usage_excludes_idle_time_and_handles_empty_samples() {
        let previous = CpuTimes {
            idle: 100,
            total: 200,
        };
        assert_eq!(
            cpu_usage(
                previous,
                CpuTimes {
                    idle: 125,
                    total: 300
                }
            ),
            Some(75)
        );
        assert_eq!(cpu_usage(previous, previous), None);
    }

    #[test]
    fn gpu_usage_uses_the_busiest_engine_after_combining_process_samples() {
        use windows::core::PWSTR;
        let mut names: Vec<Vec<u16>> = [
            "pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D",
            "pid_2_luid_0x0_0x1_phys_0_eng_0_engtype_3D",
            "pid_1_luid_0x0_0x2_phys_0_eng_0_engtype_3D",
        ]
        .iter()
        .map(|name| name.encode_utf16().chain([0]).collect())
        .collect();
        let items: Vec<_> = names
            .iter_mut()
            .zip([25.0, 35.0, 50.0])
            .map(|(name, value)| {
                let mut item = PDH_FMT_COUNTERVALUE_ITEM_W {
                    szName: PWSTR(name.as_mut_ptr()),
                    ..Default::default()
                };
                item.FmtValue.Anonymous.doubleValue = value;
                item
            })
            .collect();
        assert_eq!(
            busiest_engine(&items),
            Some(HashMap::from([((0, 1), 60), ((0, 2), 50)]))
        );
    }
}
