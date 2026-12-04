---
'pixi-marrow': patch
---

Fix the destruction chain of `MarrowSpine`.

When a display object is destroyed, every `Track` ends. This includes entries still queued behind the current one. Each `finished` promise resolves with the `destroyed` reason. It resolves once, even when the engine reports no dispose event for an entry.

The event pump drops buffered events and seals itself. No `start`, `event` or `complete` event is dispatched after destroy. Repeated `destroy()` calls stay idempotent.

Destroying one instance does not end a shared `MarrowAsset`. The asset unloads its pages only when its last holder goes.
