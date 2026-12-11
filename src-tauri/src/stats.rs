//! System meters (CPU, RAM, disk, GPU, network throughput) every second,
//! plus battery and connection status every few seconds.

use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use sysinfo::{Networks, System};
use tauri::{AppHandle, Emitter};
use windows::core::{w, PCWSTR};
use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhGetFormattedCounterValue,
    PdhOpenQueryW, PDH_FMT_COUNTERVALUE, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE,
    PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};

#[derive(Clone, Serialize)]
struct Stats {
    cpu: f32,
    ram_used: u64,
    ram_total: u64,
    /// Disk active time in % (all physical disks). None if the counter is unavailable.
    disk: Option<f32>,
    /// GPU 3D engine utilisation in % (as Task Manager shows). None if unavailable.
    gpu: Option<f32>,
    /// Bytes per second, all interfaces.
    net_down: u64,
    net_up: u64,
}

#[derive(Clone, Serialize)]
struct Battery {
    percent: u8,
    charging: bool,
    plugged: bool,
}

#[derive(Clone, Serialize)]
struct Connection {
    /// "wifi" | "ethernet" | "none"
    kind: &'static str,
    /// Wi-Fi network name or adapter profile name
    name: String,
    /// 0..=5 for Wi-Fi
    bars: Option<u8>,
    internet: bool,
}

#[derive(Clone, Serialize)]
struct Status {
    battery: Option<Battery>,
    connection: Connection,
}

// ---------- PDH (Windows performance counters) ----------

struct Pdh {
    query: PDH_HQUERY,
    disk_idle: Option<PDH_HCOUNTER>,
    gpu: Option<PDH_HCOUNTER>,
}

impl Pdh {
    fn new() -> Option<Self> {
        unsafe {
            let mut query = PDH_HQUERY::default();
            if PdhOpenQueryW(PCWSTR::null(), 0, &mut query) != 0 {
                return None;
            }
            let add = |path: PCWSTR| {
                let mut c = PDH_HCOUNTER::default();
                (PdhAddEnglishCounterW(query, path, 0, &mut c) == 0).then_some(c)
            };
            // English names so it works on any Windows display language.
            let disk_idle = add(w!("\\PhysicalDisk(_Total)\\% Idle Time"));
            let gpu = add(w!("\\GPU Engine(*engtype_3D)\\Utilization Percentage"));
            PdhCollectQueryData(query); // baseline sample for rate counters
            Some(Self { query, disk_idle, gpu })
        }
    }

    fn sample(&self) -> (Option<f32>, Option<f32>) {
        unsafe {
            if PdhCollectQueryData(self.query) != 0 {
                return (None, None);
            }
            let disk = self.disk_idle.and_then(|c| {
                let mut v = PDH_FMT_COUNTERVALUE::default();
                (PdhGetFormattedCounterValue(c, PDH_FMT_DOUBLE, None, &mut v) == 0)
                    .then(|| (100.0 - v.Anonymous.doubleValue).clamp(0.0, 100.0) as f32)
            });
            let gpu = self.gpu.and_then(|c| sum_array(c).map(|v| v.clamp(0.0, 100.0) as f32));
            (disk, gpu)
        }
    }
}

/// Sum of all instances of a wildcard counter.
unsafe fn sum_array(counter: PDH_HCOUNTER) -> Option<f64> {
    let mut size = 0u32;
    let mut count = 0u32;
    let r = PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, None);
    if r != PDH_MORE_DATA {
        return if r == 0 { Some(0.0) } else { None };
    }
    // u64 storage keeps the items correctly aligned.
    let mut buf = vec![0u64; (size as usize).div_ceil(8)];
    let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
    if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, Some(items)) != 0 {
        return None;
    }
    let slice = std::slice::from_raw_parts(items, count as usize);
    Some(
        slice
            .iter()
            .filter(|i| i.FmtValue.CStatus == 0)
            .map(|i| i.FmtValue.Anonymous.doubleValue)
            .sum(),
    )
}

// ---------- battery & connection ----------

fn battery() -> Option<Battery> {
    let mut s = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut s).ok()? };
    // 128 = no system battery, 255 = unknown
    if s.BatteryFlag & 128 != 0 || s.BatteryFlag == 255 || s.BatteryLifePercent > 100 {
        return None;
    }
    Some(Battery {
        percent: s.BatteryLifePercent,
        charging: s.BatteryFlag & 8 != 0,
        plugged: s.ACLineStatus == 1,
    })
}

fn connection() -> Connection {
    let none = Connection { kind: "none", name: String::new(), bars: None, internet: false };
    let Ok(profile) = NetworkInformation::GetInternetConnectionProfile() else { return none };
    let level = profile.GetNetworkConnectivityLevel().unwrap_or(NetworkConnectivityLevel::None);
    if level == NetworkConnectivityLevel::None {
        return none;
    }
    let wifi = profile.IsWlanConnectionProfile().unwrap_or(false);
    Connection {
        kind: if wifi { "wifi" } else { "ethernet" },
        name: profile.ProfileName().map(|h| h.to_string()).unwrap_or_default(),
        bars: if wifi { profile.GetSignalBars().ok().and_then(|r| r.Value().ok()) } else { None },
        internet: level == NetworkConnectivityLevel::InternetAccess,
    }
}

// ---------- loop ----------

pub fn spawn(app: AppHandle) {
    thread::spawn(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let mut sys = System::new();
        sys.refresh_cpu_usage(); // baseline for the next delta
        let mut nets = Networks::new_with_refreshed_list();
        let pdh = Pdh::new();
        let mut last_tick = Instant::now();
        let mut status_checked = Instant::now() - Duration::from_secs(60);

        loop {
            thread::sleep(Duration::from_millis(1000));
            let secs = last_tick.elapsed().as_secs_f64().max(0.001);
            last_tick = Instant::now();

            sys.refresh_cpu_usage();
            sys.refresh_memory();
            nets.refresh(true);
            let (down, up) = nets
                .iter()
                .filter(|(name, _)| !name.to_lowercase().contains("loopback"))
                .fold((0u64, 0u64), |(d, u), (_, n)| (d + n.received(), u + n.transmitted()));
            let (disk, gpu) = pdh.as_ref().map(|p| p.sample()).unwrap_or((None, None));

            let _ = app.emit(
                "stats",
                Stats {
                    cpu: sys.global_cpu_usage(),
                    ram_used: sys.used_memory(),
                    ram_total: sys.total_memory(),
                    disk,
                    gpu,
                    net_down: (down as f64 / secs) as u64,
                    net_up: (up as f64 / secs) as u64,
                },
            );

            // Battery / connection change rarely: check every 5 s. Emitted every time (it is
            // tiny) so a freshly (re)loaded webview gets the current state within seconds.
            if status_checked.elapsed() >= Duration::from_secs(5) {
                status_checked = Instant::now();
                let _ = app.emit("status", Status { battery: battery(), connection: connection() });
            }
        }
    });
}
