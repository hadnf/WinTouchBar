use tauri::WebviewWindow;
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::SYSTEMTIME,
        Globalization::{
            GetDateFormatEx, GetLocaleInfoEx, GetTimeFormatEx, ENUM_DATE_FORMATS_FLAGS,
            LOCALE_ITIMEMARKPOSN, LOCALE_SSHORTDATE, TIME_NOSECONDS,
        },
        System::SystemInformation::GetLocalTime,
    },
};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockDisplay {
    system: Option<String>,
    twelve: Option<String>,
    twenty_four: Option<String>,
    date: Option<String>,
    date_with_weekday: Option<String>,
    weekday: Option<String>,
}

fn read_text(mut format: impl FnMut(Option<&mut [u16]>) -> i32) -> Option<String> {
    let size = usize::try_from(format(None)).ok()?;
    if size < 2 {
        return None;
    }
    let mut buffer = vec![0; size];
    let written = usize::try_from(format(Some(&mut buffer))).ok()?;
    if written < 2 || written > buffer.len() {
        return None;
    }
    Some(String::from_utf16_lossy(&buffer[..written - 1]))
}

fn weekday_span(pattern: &str) -> Option<(usize, usize)> {
    let mut quoted = false;
    let mut chars = pattern.char_indices().peekable();
    while let Some((start, ch)) = chars.next() {
        if ch == '\'' {
            quoted = !quoted;
        } else if !quoted && ch == 'd' {
            let mut end = start + 1;
            while let Some(&(index, 'd')) = chars.peek() {
                chars.next();
                end = index + 1;
            }
            if end - start >= 3 {
                return Some((start, end));
            }
        }
    }
    None
}

fn remove_weekday(pattern: &str) -> String {
    let Some((start, end)) = weekday_span(pattern) else {
        return pattern.to_owned();
    };
    let before = &pattern[..start];
    let after = &pattern[end..];
    let trim = |ch: char| ch.is_whitespace() || matches!(ch, ',' | '，' | '、' | '-' | '.' | '/');
    for (open, close) in [('(', ')'), ('（', '）'), ('[', ']')] {
        if let (Some(left), Some(right)) = (
            before.trim_end().strip_suffix(open),
            after.trim_start().strip_prefix(close),
        ) {
            return format!("{}{}", left.trim_end(), right).trim().to_owned();
        }
    }
    let date = if before.trim_matches(trim).is_empty() {
        after.trim_start_matches(trim).to_owned()
    } else if after.trim_matches(trim).is_empty() {
        before.trim_end_matches(trim).to_owned()
    } else {
        format!("{}{}", before, after.trim_start_matches(trim))
    };
    date.trim().to_owned()
}

fn date_format(now: &SYSTEMTIME, pattern: PCWSTR) -> Option<String> {
    read_text(|buffer| unsafe {
        GetDateFormatEx(
            PCWSTR::null(),
            ENUM_DATE_FORMATS_FLAGS(0),
            Some(now),
            pattern,
            buffer,
            PCWSTR::null(),
        )
    })
}

fn time_format(now: &SYSTEMTIME, pattern: PCWSTR) -> Option<String> {
    read_text(|buffer| unsafe {
        GetTimeFormatEx(PCWSTR::null(), TIME_NOSECONDS, Some(now), pattern, buffer)
    })
}

fn clock_display(now: &SYSTEMTIME) -> ClockDisplay {
    let short_date = date_format(now, PCWSTR::null());
    let weekday = date_format(now, w!("ddd"));
    let date_pattern =
        read_text(|buffer| unsafe { GetLocaleInfoEx(PCWSTR::null(), LOCALE_SSHORTDATE, buffer) });
    let (date, date_with_weekday) =
        if let Some(pattern) = date_pattern.filter(|pattern| weekday_span(pattern).is_some()) {
            let pattern = remove_weekday(&pattern);
            let mask: Vec<u16> = pattern.encode_utf16().chain(Some(0)).collect();
            let date = (!pattern.is_empty())
                .then(|| date_format(now, PCWSTR(mask.as_ptr())))
                .flatten();
            (date, short_date)
        } else {
            let with_weekday = short_date
                .as_ref()
                .zip(weekday.as_ref())
                .map(|(date, weekday)| format!("{date} ({weekday})"));
            (short_date, with_weekday)
        };
    let marker_position = read_text(|buffer| unsafe {
        GetLocaleInfoEx(PCWSTR::null(), LOCALE_ITIMEMARKPOSN, buffer)
    });
    let twelve_hour_pattern = if marker_position.as_deref() == Some("1") {
        w!("tt h:mm")
    } else {
        w!("h:mm tt")
    };

    ClockDisplay {
        system: time_format(now, PCWSTR::null()),
        twelve: time_format(now, twelve_hour_pattern),
        twenty_four: time_format(now, w!("HH:mm")),
        date,
        date_with_weekday,
        weekday,
    }
}

#[tauri::command]
pub fn get_clock_display(window: WebviewWindow) -> Option<ClockDisplay> {
    (window.label() == "main").then(|| clock_display(&unsafe { GetLocalTime() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separates_weekday_from_regional_date_patterns() {
        assert_eq!(remove_weekday("ddd, M/d/yyyy"), "M/d/yyyy");
        assert_eq!(remove_weekday("yyyy/MM/dd (ddd)"), "yyyy/MM/dd");
        assert_eq!(
            remove_weekday("yyyy'年'M'月'd'日'（ddd）"),
            "yyyy'年'M'月'd'日'"
        );
        assert_eq!(remove_weekday("yyyy/MM/dd"), "yyyy/MM/dd");
        assert_eq!(remove_weekday("'ddd' yyyy/MM/dd"), "'ddd' yyyy/MM/dd");
    }

    #[test]
    fn windows_formats_short_date_and_both_hour_cycles() {
        let time = SYSTEMTIME {
            wYear: 2026,
            wMonth: 12,
            wDay: 17,
            wHour: 14,
            wMinute: 5,
            ..Default::default()
        };
        let display = clock_display(&time);
        assert!(display.system.is_some());
        assert!(display.date.is_some());
        assert!(display.weekday.is_some());
        assert!(display.date_with_weekday.is_some());
        assert_eq!(display.twenty_four.as_deref(), Some("14:05"));
        assert!(display.twelve.is_some_and(|value| value.contains("2:05")));
    }
}
