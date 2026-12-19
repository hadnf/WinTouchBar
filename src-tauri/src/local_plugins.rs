use serde::Serialize;
use serde_json::{Map, Value};
use std::{
    cell::RefCell,
    collections::{BTreeMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};
use tauri::{AppHandle, Manager, WebviewWindow};

static INSTALL_SEQUENCE: AtomicUsize = AtomicUsize::new(0);

#[derive(Serialize)]
pub struct PluginCatalog {
    actions: Vec<Value>,
    errors: Vec<String>,
}

fn read_text(path: &Path, limit: u64) -> Result<String, String> {
    if !fs::metadata(path)
        .map_err(|error| error.to_string())?
        .is_file()
    {
        return Err(crate::i18n::tr("Specify a file.", "ファイルを指定してください。", "请指定文件。").into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > limit {
        return Err(crate::i18n::tr("The file exceeds the size limit.", "ファイルサイズが上限を超えています。", "文件超过大小限制。").into());
    }
    String::from_utf8(bytes).map_err(|error| error.to_string())
}

fn load_asset(root: &Path, file: &str, extension: &str) -> Result<String, String> {
    let relative = Path::new(file);
    if file.contains(':') || relative.extension().and_then(|value| value.to_str()) != Some(extension)
        || !relative
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return Err(crate::i18n::format_error(["Invalid file name: {}", "無効なファイル名: {}", "文件名无效：{}"], file));
    }
    let path = root
        .join(relative)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !path.starts_with(root) {
        return Err(crate::i18n::format_error(["File outside the plugin folder: {}", "プラグインフォルダー外のファイル: {}", "文件位于插件文件夹之外：{}"], file));
    }
    read_text(&path, 256 * 1024)
}

fn load_folder(root: &Path) -> Result<Vec<Value>, String> {
    load_manifest(
        &load_asset(root, "manifest.json", "json")?,
        |file, extension| load_asset(root, file, extension),
    )
}

fn load_manifest(
    manifest: &str,
    load: impl Fn(&str, &str) -> Result<String, String>,
) -> Result<Vec<Value>, String> {
    let manifest: Value = serde_json::from_str(manifest).map_err(|error| error.to_string())?;
    let id = manifest["id"]
        .as_str()
        .filter(|id| valid_id(id) && !id.starts_with("builtin."))
        .ok_or(crate::i18n::tr("A plugin ID is required.", "プラグインの ID が必要です。", "必须指定插件 ID。"))?;
    let name = manifest["name"].as_str().unwrap_or(id);
    let version = manifest["version"]
        .as_str()
        .filter(|version| !version.trim().is_empty())
        .ok_or("A package version is required.")?;
    if let Some(minimum) = manifest.get("minHostVersion") {
        let current = env!("CARGO_PKG_VERSION");
        if !minimum.as_str().and_then(version_parts).zip(version_parts(current))
            .is_some_and(|(minimum, current)| minimum <= current)
        {
            return Err(format!("This package requires WinTouchBar {}.", minimum));
        }
    }
    let actions = manifest["actions"]
        .as_array()
        .ok_or(crate::i18n::tr("actions is required.", "actions が必要です。", "必须指定 actions。"))?;
    if actions.is_empty() || actions.len() > 32 {
        return Err(crate::i18n::tr("Provide between 1 and 32 actions.", "actions は1件以上32件以下にしてください。", "请提供 1 至 32 个操作。").into());
    }
    let mut seen = HashSet::new();
    actions
        .iter()
        .map(|entry| {
            let mut action: Map<String, Value> =
                entry.as_object().ok_or(crate::i18n::tr("Invalid action.", "無効なアクションです。", "操作定义无效。"))?.clone();
            if !matches!(action.get("kind").and_then(Value::as_str), Some("button" | "slider" | "menu" | "indicator")) {
                return Err("Choose button, slider, menu, or indicator for the action kind.".into());
            }
            let action_id = action
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| valid_id(id) && seen.insert(id.to_string()))
                .ok_or("Each action requires a unique valid ID.")?;
            let qualified = format!("{id}/{action_id}");
            for (key, extension) in [("script", "js"), ("editor", "html")] {
                if let Some(file) = action.remove(key) {
                    let file = file
                        .as_str()
                        .ok_or_else(|| crate::i18n::format_error(["Specify a file for {}.", "{} にファイルを指定してください。", "请为 {} 指定文件。"], key))?;
                    action.insert(key.into(), Value::String(load(file, extension)?));
                }
            }
            action.remove("iconSvg");
            if let Some(icon_file) = action.remove("iconFile") {
                let file = icon_file
                    .as_str()
                    .ok_or(crate::i18n::tr("Specify an SVG file for iconFile.", "iconFile に SVG ファイルを指定してください。", "请为 iconFile 指定 SVG 文件。"))?;
                action.insert("iconSvg".into(), Value::String(load(file, "svg")?));
            }
            if let Some(images) = action.remove("images") {
                let files = images.as_object().filter(|files| files.len() <= 8)
                    .ok_or("images must be an object with up to eight entries.")?;
                let mut assets = Map::new();
                for (image_id, file) in files {
                    if !valid_id(image_id) {
                        return Err("Invalid image ID.".into());
                    }
                    let asset = load(file.as_str().ok_or("Specify an SVG filename.")?, "svg")?;
                    if asset.len() > 64 * 1024 {
                        return Err("An image exceeds 64 KiB.".into());
                    }
                    assets.insert(image_id.clone(), Value::String(asset));
                }
                action.insert("images".into(), Value::Object(assets));
            }
            action.insert("id".into(), Value::String(qualified));
            action.insert("pluginName".into(), Value::String(name.into()));
            action.insert("pluginVersion".into(), Value::String(version.into()));
            action.remove("permissions");
            if let Some(permissions) = manifest.get("permissions") {
                action.insert("permissions".into(), permissions.clone());
            }
            if let Some(names) = manifest.get("names").filter(|names| names.is_object()) {
                action.insert("pluginNames".into(), names.clone());
            }
            Ok(Value::Object(action))
        })
        .collect()
}

fn valid_id(id: &str) -> bool {
    let mut bytes = id.bytes();
    let alphanumeric = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    id.len() <= 80 && bytes.next().is_some_and(alphanumeric)
        && bytes.all(|byte| alphanumeric(byte) || matches!(byte, b'.' | b'-'))
}

fn version_parts(version: &str) -> Option<[u32; 3]> {
    let mut parts = version.split('.');
    let version = [
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    ];
    parts.next().is_none().then_some(version)
}

#[tauri::command]
pub async fn list_local_plugins(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<PluginCatalog, String> {
    if window.label() != "main" {
        return Err(crate::i18n::tr("Load plugins from the touch bar.", "タッチバーから読み込んでください。", "请从触控条加载插件。").into());
    }
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("plugins");
    tauri::async_runtime::spawn_blocking(move || scan(directory))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn install_local_plugin(app: AppHandle, window: WebviewWindow) -> Result<bool, String> {
    if window.label() != "main" || super::game_controls_disabled() {
        return Err("Install plugins from the layout editor while controls are available.".into());
    }
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?.join("plugins");
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(manifest) = crate::widget_icons::pick_file(
            owner, None, None, "WinTouchBar plugin (manifest.json)\0manifest.json\0\0",
        )? else {
            return Ok(false);
        };
        if super::game_controls_disabled() {
            return Err("Game mode is active.".into());
        }
        install_package(&directory, &manifest).map(|_| true)
    }).await.map_err(|error| error.to_string())?
}

fn install_package(directory: &Path, selected: &Path) -> Result<(), String> {
    if !selected.file_name().and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("manifest.json"))
    {
        return Err("Select the plugin's manifest.json.".into());
    }
    let source = selected.parent().ok_or("The package directory is missing.")?
        .canonicalize().map_err(|error| error.to_string())?;
    let manifest = load_asset(&source, "manifest.json", "json")?;
    let assets = RefCell::new(BTreeMap::new());
    let actions = load_manifest(&manifest, |file, extension| {
        let asset = load_asset(&source, file, extension)?;
        assets.borrow_mut().insert(file.to_string(), asset.clone());
        Ok(asset)
    })?;
    let id = actions[0]["id"].as_str().and_then(|id| id.split_once('/')).ok_or("Missing package ID.")?.0;
    if scan(directory.to_path_buf())?.actions.iter().any(|action| {
        action["id"].as_str().and_then(|key| key.split_once('/')).is_some_and(|(key, _)| key == id)
    }) {
        return Err(format!("Package {id} is already installed. Use its existing folder to update it."));
    }
    let directory = directory.canonicalize().map_err(|error| error.to_string())?;
    let staging = directory.join(format!(".installing-{}-{}", std::process::id(), INSTALL_SEQUENCE.fetch_add(1, Ordering::Relaxed)));
    fs::create_dir(&staging).map_err(|error| error.to_string())?;
    let publish = || -> Result<(), String> {
        fs::write(staging.join("manifest.json"), manifest).map_err(|error| error.to_string())?;
        for (relative, asset) in assets.into_inner() {
            let path = staging.join(relative);
            fs::create_dir_all(path.parent().ok_or("Invalid asset path.")?).map_err(|error| error.to_string())?;
            fs::write(path, asset).map_err(|error| error.to_string())?;
        }
        let target = directory.join(id);
        if target.exists() {
            return Err(format!("The destination for {id} already exists."));
        }
        fs::rename(&staging, target).map_err(|error| error.to_string())
    };
    let result = publish();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

fn scan(directory: PathBuf) -> Result<PluginCatalog, String> {
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let root = directory
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let folders = fs::read_dir(&root).map_err(|error| error.to_string())?;
    let mut catalog = PluginCatalog {
        actions: Vec::new(),
        errors: Vec::new(),
    };
    let mut folders: Vec<_> = folders.filter_map(Result::ok).collect();
    let mut packages = HashSet::new();
    folders.sort_by_key(|entry| entry.file_name());
    for folder in folders {
        if folder.file_name().to_string_lossy().starts_with(".installing-") {
            continue;
        }
        let path = folder.path();
        if !path.is_dir() || !path.join("manifest.json").exists() {
            continue;
        }
        let result = path
            .canonicalize()
            .map_err(|error| error.to_string())
            .and_then(|path| {
                if path.parent() != Some(root.as_path()) {
                    return Err(crate::i18n::tr("This link points outside the plugin folder.", "プラグインフォルダー外へのリンクです。", "此链接指向插件文件夹之外。").into());
                }
                load_folder(&path)
            });
        match result {
            Ok(actions) => {
                let id = actions[0]["id"].as_str().unwrap().split('/').next().unwrap();
                if packages.insert(id.to_string()) {
                    catalog.actions.extend(actions);
                } else {
                    catalog.errors.push(format!("{}: Duplicate package {id}.", folder.file_name().to_string_lossy()));
                }
            }
            Err(error) => catalog
                .errors
                .push(format!("{}: {error}", folder.file_name().to_string_lossy())),
        }
    }
    let bundled_assets = |file: &str, extension: &str| match (file, extension) {
        ("counter.js", "js") => {
            Ok(include_str!("../../examples/plugins/counter/counter.js").into())
        }
        ("settings.html", "html") => {
            Ok(include_str!("../../examples/plugins/counter/settings.html").into())
        }
        ("slider.js", "js") => Ok(include_str!("../../examples/plugins/counter/slider.js").into()),
        ("menu.js", "js") => Ok(include_str!("../../examples/plugins/counter/menu.js").into()),
        _ => Err(crate::i18n::format_error(["Bundled file not found: {}", "同梱ファイルが見つかりません: {}", "未找到随附文件：{}"], file)),
    };
    if !packages.contains("example.counter") {
        catalog.actions.extend(load_manifest(
            include_str!("../../examples/plugins/counter/manifest.json"),
            bundled_assets,
        )?);
    }
    Ok(catalog)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_the_example_and_rejects_parent_paths() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/plugins/counter")
            .canonicalize()
            .unwrap();
        let actions = load_folder(&root).unwrap();
        assert_eq!(actions[0]["id"], "example.counter/count");
        assert!(actions[0]["script"].as_str().unwrap().contains("setDisplay"));
        assert!(actions[2]["editor"]
            .as_str()
            .unwrap()
            .contains("setSettings"));
        assert_eq!(actions[1]["id"], "example.counter/slider");
        assert_eq!(actions[1]["slider"]["max"], 100);
        assert!(load_asset(&root, "../counter/counter.js", "js").is_err());
    }

    #[test]
    fn loads_a_declarative_palette_without_a_script() {
        let manifest = r#"{
            "version": "1.0.0",
            "id": "test.symbols",
            "actions": [{
                "id": "picker",
                "name": "Symbols",
                "kind": "menu",
                "showCollapseButtons": true,
                "palette": [{"label": "Arrows", "items": [{"label": "Right", "insertText": "→"}]}]
            }, {
                "id": "phrases",
                "name": "Phrases",
                "kind": "menu",
                "palette": {"settingsKey": "phrases"},
                "defaultSettings": {"phrases": [{"insertText": "Hello!"}]}
            }]
        }"#;
        let actions = load_manifest(manifest, |_, _| panic!("Unexpected asset")).unwrap();
        assert_eq!(actions[0]["id"], "test.symbols/picker");
        assert!(actions[0].get("script").is_none());
        assert_eq!(actions[0]["showCollapseButtons"], true);
        assert_eq!(actions[0]["palette"][0]["items"][0]["insertText"], "→");
        assert_eq!(actions[1]["palette"]["settingsKey"], "phrases");
        assert_eq!(actions[1]["defaultSettings"]["phrases"][0]["insertText"], "Hello!");
    }

    #[test]
    fn uses_package_permissions_and_rejects_conflicting_action_ids() {
        let manifest = r#"{
            "id": "test.permissions",
            "version": "1.0.0",
            "permissions": ["audio.read"],
            "actions": [{ "id": "status", "name": "Status", "kind": "indicator", "permissions": ["text.insert"] }]
        }"#;
        let actions = load_manifest(manifest, |_, _| panic!("Unexpected asset")).unwrap();
        assert_eq!(actions[0]["permissions"], serde_json::json!(["audio.read"]));
        let mut duplicate: Value = serde_json::from_str(manifest).unwrap();
        let action = duplicate["actions"][0].clone();
        duplicate["actions"].as_array_mut().unwrap().push(action);
        assert!(load_manifest(&duplicate.to_string(), |_, _| panic!("Unexpected asset")).is_err());
    }

    #[test]
    fn installs_referenced_files_and_leaves_existing_packages_intact() {
        struct TestFolder(PathBuf);
        impl Drop for TestFolder {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let root = std::env::temp_dir().join(format!(
            "touchbar-plugin-test-{}-{}",
            std::process::id(),
            INSTALL_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let root = TestFolder(root);
        let source = root.0.join("source");
        let installed = root.0.join("installed");
        fs::create_dir_all(source.join("scripts")).unwrap();
        let manifest = source.join("manifest.json");
        fs::write(&manifest, r#"{
            "id": "test.install",
            "version": "1.0.0",
            "actions": [{ "id": "status", "name": "Status", "kind": "indicator", "script": "scripts/status.js" }]
        }"#).unwrap();
        let script = source.join("scripts/status.js");
        fs::write(&script, "touchBar.setDisplay({title:'first'});").unwrap();
        fs::write(source.join("unreferenced.txt"), "not part of the package").unwrap();
        install_package(&installed, &manifest).unwrap();
        let destination = installed.join("test.install");
        assert!(!destination.join("unreferenced.txt").exists());
        fs::write(&script, "touchBar.setDisplay({title:'second'});").unwrap();
        assert!(install_package(&installed, &manifest).is_err());
        assert!(fs::read_to_string(destination.join("scripts/status.js")).unwrap().contains("first"));
    }
}
