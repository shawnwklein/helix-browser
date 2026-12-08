import { useEffect, useMemo, useState } from "react";
import { COMMANDS } from "../lib/starters";
import { ConnectionsSheet } from "./Connections";
import { useHelix } from "../store";

export function CommandPalette() {
  const s = useHelix();
  const [q, setQ] = useState("");
  const items = useMemo(() => {
    const all = [
      { k: "new", label: "New thread", run: () => s.newTab() },
      {
        k: "outlook",
        label: "Add work Outlook Face",
        run: () => s.addOutlook("outlook-work"),
      },
      {
        k: "outlook-personal",
        label: "Add personal Microsoft Outlook",
        run: () => s.addOutlook("outlook-personal"),
      },
      { k: "face", label: "New Face", run: () => s.setFaceNamerOpen(true) },
      { k: "continuum", label: "Toggle Continuum", run: s.toggleContinuum },
      { k: "mind", label: "Toggle Split Mind", run: s.toggleMind },
      { k: "settings", label: "AI connections — subscriptions and API keys", run: () => s.setSettingsOpen(true) },
      ...COMMANDS.map((c) => ({
        k: c.cmd,
        label: `${c.cmd} — ${c.hint}`,
        run: () => s.runCommand(c.cmd.slice(1)),
      })),
    ];
    const n = q.toLowerCase();
    return n ? all.filter((i) => i.label.toLowerCase().includes(n) || i.k.includes(n)) : all;
  }, [q, s]);

  useEffect(() => {
    if (!s.commandOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && items[0]) {
        e.preventDefault();
        items[0].run();
        s.setCommandOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, s]);

  if (!s.commandOpen) return null;
  return (
    <div className="modal-back" onClick={() => s.setCommandOpen(false)}>
      <div className="palette" onClick={(e) => e.stopPropagation()}>
        <input
          autoFocus
          placeholder="Command Helix…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {items.map((i, n) => (
          <button
            key={i.k}
            className={`pal-item${n === 0 ? " active" : ""}`}
            onClick={() => {
              i.run();
              s.setCommandOpen(false);
            }}
          >
            {i.label}
            <kbd>{i.k}</kbd>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Settings is the AI connections sheet: subscriptions, API keys, order. */
export function SettingsModal() {
  return <ConnectionsSheet />;
}
