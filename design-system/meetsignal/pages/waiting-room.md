# Waiting Room Page Overrides

> **PROJECT:** MeetSignal
> **Page Type:** In-product lobby / admission status

> Rules in this file override the Master file for the waiting-room and host-admission surfaces.

---

## Page-Specific Rules

### Layout

- Centered status card (`max-w-lg`) on the waiting visitor surface; host admission list lives in the existing participants side panel.
- Use Master spacing tokens (`--space-md` / `--space-lg`) and 44px minimum controls.

### Status communication

- Waiting visitors get one `role="status"` region with a full sentence (e.g. "Waiting for the host to admit you"), not a bare count.
- Host waiting list uses `role="status"` for the queue count ("2 people waiting") without moving focus on each update.
- Denied visitors use `role="alert"` with a recovery link back to the lobby.

### Interaction

- Admit / Deny / Admit all are labeled buttons with visible focus rings (`focus-visible:ring-2 focus-visible:ring-ring`).
- Disabled controls use native `disabled` and reduced emphasis; they are not clickable.
