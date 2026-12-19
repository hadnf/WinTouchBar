use std::{collections::HashMap, ptr, slice, sync::Mutex, time::Instant};
use tauri::WebviewWindow;
use windows::Win32::{
    Foundation::NO_ERROR,
    NetworkManagement::{
        IpHelper::{FreeMibTable, GetIfTable2, MIB_IF_ROW2, MIB_IF_TABLE2},
        Ndis::IfOperStatusUp,
    },
};

use crate::presentmon::{FpsReading, FpsSampler};

#[derive(Default)]
struct TelemetrySampler {
    network: Option<NetworkSnapshot>,
    fps: FpsSampler,
}

static TELEMETRY: Mutex<Option<TelemetrySampler>> = Mutex::new(None);

#[derive(serde::Serialize)]
pub struct GameTelemetry {
    network: Option<NetworkReading>,
    fps: Option<FpsReading>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkReading {
    connected: bool,
    upload_bps: Option<f64>,
    download_bps: Option<f64>,
}

struct NetworkSnapshot {
    time: Instant,
    interfaces: HashMap<u128, (u64, u64)>,
}

impl NetworkSnapshot {
    fn read() -> Option<Self> {
        let mut table: *mut MIB_IF_TABLE2 = ptr::null_mut();
        if unsafe { GetIfTable2(&mut table) } != NO_ERROR || table.is_null() {
            return None;
        }
        let interfaces = unsafe {
            let rows: &[MIB_IF_ROW2] = slice::from_raw_parts(
                ptr::addr_of!((*table).Table).cast(),
                (*table).NumEntries as usize,
            );
            let interfaces = rows
                .iter()
                // Hardware interfaces avoid counting the same traffic again in VPN adapters.
                .filter(|row| {
                    row.OperStatus == IfOperStatusUp
                        && row.InterfaceAndOperStatusFlags._bitfield & 1 != 0
                })
                .map(|row| (row.InterfaceGuid.to_u128(), (row.OutOctets, row.InOctets)))
                .collect();
            FreeMibTable(table.cast());
            interfaces
        };
        Some(Self {
            time: Instant::now(),
            interfaces,
        })
    }

    fn reading(&self, previous: Option<&Self>) -> NetworkReading {
        let rates = previous.and_then(|previous| {
            let elapsed = self.time.duration_since(previous.time).as_secs_f64();
            if elapsed == 0.0 {
                return None;
            }
            let mut deltas = self
                .interfaces
                .iter()
                .filter_map(|(id, &(sent, received))| {
                    let &(previous_sent, previous_received) = previous.interfaces.get(id)?;
                    Some((
                        sent.checked_sub(previous_sent)?,
                        received.checked_sub(previous_received)?,
                    ))
                });
            let (sent, received) = deltas.next()?;
            let (sent, received) = deltas.fold(
                (sent as f64, received as f64),
                |(sent, received), (up, down)| (sent + up as f64, received + down as f64),
            );
            Some((sent * 8.0 / elapsed, received * 8.0 / elapsed))
        });
        NetworkReading {
            connected: !self.interfaces.is_empty(),
            upload_bps: rates.map(|(up, _)| up),
            download_bps: rates.map(|(_, down)| down),
        }
    }
}

#[tauri::command]
pub async fn get_game_telemetry(
    window: WebviewWindow,
    network: bool,
    fps: bool,
) -> Result<GameTelemetry, String> {
    if window.label() != "main" {
        return Err(crate::i18n::tr("Use this action from the touch bar.", "タッチバーから操作してください。", "请在触控条上执行此操作。").into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = TELEMETRY.lock().map_err(|error| error.to_string())?;
        if !network && !fps {
            *state = None;
            return Ok(GameTelemetry {
                network: None,
                fps: None,
            });
        }
        let sampler = state.get_or_insert_with(TelemetrySampler::default);
        let next = network.then(NetworkSnapshot::read).flatten();
        let reading = next
            .as_ref()
            .map(|sample| sample.reading(sampler.network.as_ref()));
        sampler.network = next;
        let fps = if fps {
            Some(sampler.fps.sample())
        } else {
            sampler.fps = FpsSampler::default();
            None
        };
        Ok(GameTelemetry {
            network: reading,
            fps,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn reads_windows_interface_counters() {
        let snapshot = NetworkSnapshot::read().expect("Windows interface table");
        assert_eq!(
            snapshot.reading(None).connected,
            !snapshot.interfaces.is_empty()
        );
    }

    #[test]
    fn calculates_bits_per_second_and_ignores_new_or_reset_counters() {
        let time = Instant::now();
        let previous = NetworkSnapshot {
            time,
            interfaces: HashMap::from([(1, (100, 200)), (2, (200, 300))]),
        };
        let next = NetworkSnapshot {
            time: time + Duration::from_secs(2),
            interfaces: HashMap::from([(1, (300, 600)), (2, (1, 2)), (3, (10000, 10000))]),
        };
        let result = next.reading(Some(&previous));
        assert_eq!(result.upload_bps, Some(800.0));
        assert_eq!(result.download_bps, Some(1600.0));
        assert!(next.reading(None).upload_bps.is_none());
    }
}
