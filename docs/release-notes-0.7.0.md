# DSH HUD 0.7.0

## Added

- **Macro manager (R-9)**: manage custom macros inside the panel — create, edit and delete,
  saved straight to `<userData>\macros.json` (normally `...\udd\macros.json`) and effective
  immediately. A legacy `%LOCALAPPDATA%\dsh-hud\macros.json` is still read once for migration.
  The six built-in macros stay read-only. One **新建** button creates when the form is empty and
  saves when it has content; **删除** is enabled only while a custom macro is selected.
- **Panel balance (R-5)**: the command palette shows your balance (`¥ 12.34`).
  Source order: `balance.json` in the HUD data folder, then `DEEPSEEK_BALANCE`
  (`12.34`, `¥12.34`, `USD 4.5`), 60 s cache; hidden when unavailable.

## Fixed

- First expand no longer flashes a stale capsule frame (hide → wait for `hud:painted` → show).
- `dispose` no longer resurrects `discovery.json` from an in-flight write.
- Balance env parsing accepts an object; the balance cache no longer treats `null` as a valid hit.

## Notes / still open

- The running-turn ring ("blue band") and completion dot rely on **plugin** events
  (`agent/status`, `session/event`), so they need the matching plugin 0.7.0 and a DSH restart.
  The plugin re-announces an active turn every 60 s so a HUD restarted mid-turn catches up.
- Pending confirmations (not changed in 0.7.0): the ring has no "waiting for approval" state of
  its own — approvals currently surface only through the normal completion/notify path.

## Tests

143/143 passing.
