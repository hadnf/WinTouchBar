# WinTouchBar

**English** · [日本語](README.ja.md)

## About WinTouchBar

WinTouchBar is a customizable Windows touch bar app for the CORSAIR XENEON EDGE. The touch bar appears along the bottom of the display, where you can switch between running apps or control volume and media with a tap. Add a clock and CPU or GPU usage graphs to keep that information visible while you work.

- **Profiles for different tasks**

  Save a different button layout for each profile. Switch to an app-specific layout based on the window title, or show a dedicated layout when a text field gains focus or you select text. Text-editing profiles can include shortcuts such as Copy and Paste, as well as emoji and text snippets.

- **In-game monitoring**

  A green border appears when a registered game window is in the foreground. Game mode disables input from the touch bar while continuing to display CPU and GPU usage, network traffic, FPS, and other metrics. FPS reporting requires Intel PresentMon Service.

- **Custom layouts and plugins**

  Drag widgets onto the touch bar in the layout editor and resize supported buttons in grid blocks. Group buttons or add shortcuts to your favorite apps and websites. Plugins can add buttons, sliders, nested menus, and display-only tiles. The guide below uses the bundled counter to show how to place and configure a plugin.

## Download

Download the Windows x64 installer from the [latest release](https://github.com/hadnf/WinTouchBar/releases/latest). In **Assets**, select the file ending in `_x64-setup.exe`. The installer is unsigned. If the WebView2 Runtime is missing, setup requires an internet connection.

## Add your first plugin

1. Copy the entire [counter example folder](examples/plugins/counter) to `%APPDATA%\app.wintouchbar.desktop\plugins\counter`. Keep `manifest.json` directly inside the plugin folder.
2. Start WinTouchBar or restart it if it is already running. In the layout editor, drag **Counter** from **Example** onto the touch bar.
3. Open the settings with the wrench icon and change the label or increment. Select **Apply**, then **Done** in the layout editor to save.
4. Tap to increment the count or press and hold to reset it. Set the width to one block to show only the number.

The app also bundles the example. When a valid local copy with the same package ID loads, WinTouchBar uses that copy. Change the `id` when creating a separate plugin.

Use **Preview Action** in the settings panel to try draft settings, different widths, and the transition to game mode. Preview disables network requests, text insertion, and writes to shared settings. Plugin authors can use `touchBar.preview` to show values specific to the preview. Package load errors appear in the catalog. Runtime errors and output from `touchBar.log()` appear in the WebView console during development.

## Packages and installation

A package consists of a UTF-8 `manifest.json` and the JS, HTML, and SVG files it references. Distribute the entire folder. Users copy the package folder to `%APPDATA%\app.wintouchbar.desktop\plugins`. WinTouchBar loads additions and updates at startup.

```json
{
  "id": "com.example.counter",
  "name": "Counter Tools",
  "version": "1.0.0",
  "minHostVersion": "0.1.0",
  "actions": [
    {
      "id": "count",
      "name": "Counter",
      "kind": "button",
      "script": "counter.js",
      "icon": "＋",
      "longPress": true,
      "width": { "initial": 2, "min": 1, "max": 4 },
      "defaultSettings": { "increment": 1 },
      "settingsFields": {
        "increment": { "type": "number", "label": "Increment", "min": 1, "max": 100, "step": 1 }
      }
    }
  ]
}
```

- A package requires `id`, `version`, and 1–32 `actions`. Each action requires `id`, `name`, and `kind`. IDs can contain up to 80 lowercase ASCII letters, digits, periods, and hyphens. The first character must be a lowercase letter or digit. Keep IDs stable after publishing.
- `minHostVersion` is optional. Use the `major.minor.patch` format when specifying it. To localize the package or action `name`, use `names` with locale keys such as `ja`.
- Use integers for `width` and keep `min ≤ initial ≤ max`. The defaults are `initial: 2`, `min: 1`, and `max: 30`. The grid has 32 columns, and WinTouchBar reserves the two end columns for its collapse controls. Read the actual width from `touchBar.layout.span`.
- `maxInstances` limits the number of instances per profile. Omit it or set it to `null` to allow any number. Set `allowInGroup: false` to keep the action out of button groups.
- `script`, `editor`, and `iconFile` are paths relative to the package folder. Use short text or an emoji for `icon` and an SVG for `iconFile`. Declare up to eight alternate SVGs with `"images": { "on": "icons/on.svg" }`.

Each placement of the same action gets its own `instanceId` and settings. For example, you can place the same lighting action twice and configure one instance for a desk and the other for a room.

## Action types

| `kind` | Configuration and behavior |
| --- | --- |
| `button` | A tap emits `tap`. With `longPress: true`, pressing and holding emits `longPress` and suppresses the `tap` event on release. |
| `slider` | Set `min`, `max`, `step`, and `initial` in `slider`. Tap to expand the control. With `longPressDrag: true`, press and hold, then drag left or right without lifting your finger. |
| `menu` | Define the initial hierarchy in `palette` or set it from a script with `setMenu(items)`. WinTouchBar provides horizontal scrolling and controls for going back and closing the menu. |
| `indicator` | A display-only tile. Update values or progress at startup or when permitted system information changes. |

Use `change` for live previews and `commit` for actions that apply the value, such as sending it to an external service. WinTouchBar throttles `change` to the rendering frame rate. Always read the final value from the `value` in `commit`. If an interaction is interrupted, `cancel` fires and the thumb returns to the last committed value. Use `setValue(number)` to reflect a current value from an external service or other source. It updates the slider without emitting interaction events.

### Menu example

```js
touchBar.on('visible', () => {
  touchBar.setMenu([
    { label: 'Room', items: [
      { id: 'dim', label: 'Dim', icon: '◐' },
      { id: 'bright', label: 'Bright', icon: '☀' },
    ] },
    { id: 'off', label: 'Turn off' },
  ]);
});

touchBar.on('menuSelect', ({ id }) => {
  touchBar.setDisplay({ subtitle: id });
});
```

A submenu has a `label` and `items`. A selectable action has a `label` and an `id` that is unique across the menu. Both can have an `icon`. To refresh the menu when it opens, call `setMenu()` from `menuOpen`. Use `setMenu(items, { title: 'Question' })` to add a heading to the top-level list. Replacing an open menu returns it to the top level. To read the initial items from settings, use `"palette": { "settingsKey": "items" }`.

For a text-snippet item, supply `insertText` in place of `id`. This requires the `text.insert` permission. A snippet must be a single line with no control characters and at most 1,024 UTF-16 code units. WinTouchBar inserts it into the editable field that was active when the menu opened. A menu can have up to eight levels, 256 items per list, and 2,048 items in total.

## JavaScript API

Each placement runs its script in an isolated worker. If you use a bundler, bundle the dependencies into a single JS file. Register event handlers with `touchBar.on(name, handler)` at the top of the script. The call returns an unsubscribe function.

| Property | Value |
| --- | --- |
| `instanceId`, `locale`, `preview` | The placement ID, app locale, and whether the action is in preview. |
| `layout.span`, `appearance.scheme` | The actual width and the Windows color scheme, either `dark` or `light`. |
| `interaction` | `enabled`, `visible`, and a `reason` when interaction is unavailable, such as `gameMode`, `covered`, or `inactive`. |
| `gameMode.active` | The read-only game mode state determined by WinTouchBar. |
| `settings`, `settingsVersion` | Settings for the placement and the version of their stored format. |
| `state` | A free-form object that lasts while the worker is running. |
| `sharedSettings` | A persistent JSON object accessible to placements from the same package. |
| `permissions`, `profileId`, `system` | Granted permissions, the profile ID when permitted, and system state. |

| Event | Payload |
| --- | --- |
| `visible` | Initial snapshot. WinTouchBar initializes the properties before calling the handler. |
| `hidden` | `{ reason }`. This fires before the active worker stops. Save important data before this event. |
| `tap`, `longPress`, `menuOpen` | No payload. |
| `change`, `commit` | `{ value }` |
| `cancel` | `{ reason, value? }`. If WinTouchBar stops the worker, the payload may contain only the reason. |
| `menuSelect` | `{ id }` |
| `layoutChanged`, `interactionChanged`, `gameModeChanged`, `appearanceChanged` | The latest value of the corresponding property. |
| `settingsChanged`, `sharedSettingsChanged`, `permissionsChanged`, `profileChanged`, `systemChanged` | The latest value of the corresponding property. |

- `setDisplay({ title, subtitle, icon, image, color, value, progress })` updates the specified display properties. Use a bundled SVG ID for `image`, `#RRGGBB` for `color`, and a value from 0 to 1 for `progress`. Buttons, menus, and display-only tiles can also show progress and secondary text. Update slider values with `setValue()`.
- `setSharedSettings(object)` replaces the settings shared by the package. When another placement changes them, WinTouchBar emits `sharedSettingsChanged`. Per-placement and shared settings each accept a JSON object of up to 32,768 UTF-16 code units. Keep passwords and access tokens out of these settings.
- `log(message)` writes to the development console with the action ID.

### Game mode

WinTouchBar manages game mode. When it enters game mode, it blocks input, closes menus and sliders, and stops restoring the cursor position. Active workers receive shutdown notifications such as `gameModeChanged` and stop after a short grace period. New external operations are blocked during shutdown. The touch bar shows the last available state during game mode. When interaction resumes, WinTouchBar passes the latest state to new workers.

## Settings and permissions

Use `defaultSettings` and `settingsFields` for standard settings. Supported field types are `text`, `number`, `boolean`, and `select`. For `number`, you can specify `min`, `max`, and `step`. For `select`, use `options: [{ "value": "...", "label": "..." }]`. Use `settingsByLocale` to override defaults by locale for new placements. Use `settingsVersion` to identify the settings format and handle older stored formats when reading settings, if necessary.

For a custom settings panel, specify `"editor": "settings.html"`. The HTML can contain inline CSS and JavaScript. After `touchbar-ready`, read the current values with `touchBar.getSettings()`. Update the draft on each edit with `touchBar.setSettings(object)`. The user saves the changes with **Apply** and **Done**. The settings panel API provides access to settings and `locale`.

Declare the permissions the package needs in the `permissions` array. The user grants them per placement under **Plugin permissions** in the wrench menu.

| Permission | Access |
| --- | --- |
| `profile.read` | The current profile ID. Access is limited to the ID and excludes the foreground window title and process information. |
| `system.usage` | `system.usage.cpu` and `system.usage.memory`. Both are `null` until readings are available. |
| `audio.read` | `system.audio.level` from 0 to 1 and `system.audio.muted`. Audio state is `null` until it is available. |
| `media.read` | `system.media.playing`, `system.media.title`, and `system.media.artist`. |
| `text.insert` | Insertion of a text snippet selected by the user from a menu. |
| `network:https://api.example.com` | Requests to the specified HTTPS origin. The port is part of the origin. |

Send requests with `await touchBar.request(url, { method, headers, body })`. The result is `{ status, ok, body }`, where `body` is a string. Supported methods are `GET`, `POST`, `PUT`, `PATCH`, and `DELETE`. Supported headers are `Accept`, `Content-Type`, and `Authorization`. Request and response bodies are limited to 64 KiB each, and the timeout is 10 seconds. Requests omit browser credentials and disallow redirects. The destination must allow CORS requests from the WebView. If you poll to keep state in sync, schedule the next request after the current one finishes. WinTouchBar aborts pending requests when interaction becomes unavailable. A request that has already reached the destination may still complete there.

The plugin SDK blocks game mode changes, generic Tauri commands, file operations, shell execution, and arbitrary mouse or keyboard input.

## Bundled example

| File | What it demonstrates |
| --- | --- |
| [manifest.json](examples/plugins/counter/manifest.json) | Multiple actions in one package, widget widths, and standard and custom settings. |
| [counter.js](examples/plugins/counter/counter.js) | Tap and long-press events, temporary state per placement, and display changes based on width. |
| [slider.js](examples/plugins/counter/slider.js) | Previewing, committing, and canceling slider changes. |
| [menu.js](examples/plugins/counter/menu.js) | A prime-number quiz with four choices generated each time the menu opens and the result shown one level down. |
| [settings.html](examples/plugins/counter/settings.html) | Setting the upper limit of the prime-number quiz. The default is 100, with an allowed range of 8–10,000. |

## License

WinTouchBar is licensed under the [Apache License 2.0](LICENSE).
