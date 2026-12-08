import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchConnections,
  listModels,
  saveConnections,
  testConnection,
  type CatalogEntry,
  type ConnectionDraft,
  type ConnectionsPayload,
  type PublicConnection,
  type TestResult,
} from "../lib/client";
import { useHelix } from "../store";

type Row = ConnectionDraft & {
  /** Saved key shown as …abcd; never the key itself. */
  keyHint?: string;
  hasKey?: boolean;
  source?: "env" | "user";
};

function fromPublic(c: PublicConnection): Row {
  return {
    id: c.id,
    kind: c.kind,
    enabled: c.enabled,
    label: c.label,
    baseUrl: c.baseUrl,
    model: c.model,
    command: c.command,
    keyHint: c.keyHint,
    hasKey: c.hasKey,
    source: c.source,
  };
}

function nid(kind: string) {
  return `${kind}-${Math.random().toString(36).slice(2, 8)}`;
}

function rowName(r: Row, cat?: CatalogEntry) {
  if (r.label) return r.label;
  if (r.kind === "compatible") return r.model ? r.model.split(/[/:]/)[0] : "Other AI";
  return cat?.name || r.kind;
}

/** A connection can answer once it has what it needs. */
function ready(r: Row, cat?: CatalogEntry) {
  if (!cat) return false;
  if (cat.family === "subscription" || r.kind === "compatible") return true;
  return Boolean(r.apiKey || r.hasKey);
}

export function ConnectionsSheet() {
  const s = useHelix();
  const [data, setData] = useState<ConnectionsPayload | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({});
  const [loadError, setLoadError] = useState("");
  const dirty = useRef(false);

  useEffect(() => {
    if (!s.settingsOpen) return;
    let live = true;
    dirty.current = false;
    setEditing(null);
    setTests({});
    fetchConnections()
      .then((d) => {
        if (!live) return;
        setData(d);
        setRows(d.connections.map(fromPublic));
        setLoadError("");
      })
      .catch(() => live && setLoadError("Helix could not read your saved connections. Reload the window."));
    return () => {
      live = false;
    };
  }, [s.settingsOpen]);

  const catalog = useMemo(
    () => new Map((data?.catalog || []).map((c) => [c.kind, c])),
    [data],
  );

  const change = (id: string, patch: Partial<Row>) => {
    dirty.current = true;
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const move = (id: string, by: number) => {
    dirty.current = true;
    setRows((rs) => {
      const i = rs.findIndex((r) => r.id === id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= rs.length) return rs;
      const next = rs.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };

  const add = (kind: string) => {
    const cat = catalog.get(kind);
    const id = cat?.family === "subscription" ? kind : nid(kind);
    if (rows.some((r) => r.id === id)) {
      setEditing(id);
      return;
    }
    dirty.current = true;
    setRows((rs) => [
      ...rs,
      {
        id,
        kind,
        enabled: true,
        baseUrl: kind === "compatible" ? data?.presets[0]?.baseUrl : undefined,
      },
    ]);
    if (cat?.family !== "subscription") setEditing(id);
  };

  const remove = (id: string) => {
    dirty.current = true;
    setRows((rs) => rs.filter((r) => r.id !== id));
    if (editing === id) setEditing(null);
  };

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const closing = useRef(false);

  const close = useCallback(async () => {
    if (closing.current) return;
    closing.current = true;
    try {
      if (dirty.current) {
        try {
          await saveConnections(
            rowsRef.current.map(({ keyHint, hasKey, source, ...draft }) => draft),
          );
          dirty.current = false;
        } catch {
          setLoadError("Helix could not save your connections. Try again.");
          return;
        }
      }
      const st = useHelix.getState();
      await st.refreshStatus();
      st.setSettingsOpen(false);
    } finally {
      closing.current = false;
    }
  }, []);

  // Registered once per opening. Other key handlers update the store during
  // the same keypress; a listener that re-subscribed on every render would be
  // swapped out mid-dispatch and never see Escape.
  useEffect(() => {
    if (!s.settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s.settingsOpen, close]);

  const runTest = async (r: Row) => {
    setTests((t) => ({ ...t, [r.id]: "running" }));
    const { keyHint, hasKey, source, ...draft } = r;
    try {
      const res = await testConnection(draft);
      setTests((t) => ({ ...t, [r.id]: res }));
    } catch (err) {
      setTests((t) => ({ ...t, [r.id]: { ok: false, error: String((err as Error).message || err) } }));
    }
  };

  if (!s.settingsOpen) return null;

  const subs = data?.subscriptions || [];
  const apiKinds = (data?.catalog || []).filter((c) => c.family !== "subscription");
  const usable = rows.filter((r) => r.enabled && ready(r, catalog.get(r.kind)));

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && void close()}>
      <div className="modal connections" role="dialog" aria-label="AI connections">
        <div className="pane-kicker">AI connections</div>
        <h2>Connect your AI</h2>
        <p>
          Use a subscription you already pay for, or an API key with credits. Helix asks them
          top to bottom and moves to the next one when one runs out or is signed out.
        </p>
        {loadError && <div className="err">{loadError}</div>}

        <section className="conn-section">
          <h3>
            Your order{" "}
            <span>{usable.length ? `${usable.length} ready` : "none ready — Helix stays in demo orbit"}</span>
          </h3>
          {rows.length === 0 && (
            <div className="conn-empty">Add a subscription or a key below.</div>
          )}
          {rows.map((r, i) => {
            const cat = catalog.get(r.kind);
            const t = tests[r.id];
            const open = editing === r.id;
            const sub = subs.find((x) => x.kind === r.kind);
            const missing = cat?.family === "subscription" && sub && !sub.installed;
            return (
              <div key={r.id} className={`conn-row${r.enabled ? "" : " off"}${open ? " open" : ""}`}>
                <div className="conn-main">
                  <span className="conn-rank">{i + 1}</span>
                  <div className="conn-who">
                    <b>{rowName(r, cat)}</b>
                    <span>
                      {cat?.family === "subscription" ? "Subscription" : "API"} · {cat?.vendor}
                      {r.model ? ` · ${r.model}` : ""}
                      {cat?.x ? " · web + X" : cat?.web ? " · web" : " · Helix search"}
                    </span>
                  </div>
                  <div className="conn-actions">
                    <button title="Move up" aria-label="Move up" disabled={i === 0} onClick={() => move(r.id, -1)}>
                      ↑
                    </button>
                    <button
                      title="Move down"
                      aria-label="Move down"
                      disabled={i === rows.length - 1}
                      onClick={() => move(r.id, 1)}
                    >
                      ↓
                    </button>
                    <button onClick={() => runTest(r)} disabled={t === "running" || !ready(r, cat)}>
                      {t === "running" ? "Testing…" : "Test"}
                    </button>
                    <button onClick={() => setEditing(open ? null : r.id)}>{open ? "Close" : "Edit"}</button>
                    <label className="conn-switch" title={r.enabled ? "On" : "Off"}>
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={(e) => change(r.id, { enabled: e.target.checked })}
                      />
                      <i />
                    </label>
                  </div>
                </div>
                {missing && (
                  <div className="conn-note warn">
                    Not installed on this computer. {sub?.installHint}
                  </div>
                )}
                {!ready(r, cat) && !open && cat?.family === "api" && (
                  <div className="conn-note warn">Needs an API key.</div>
                )}
                {t && t !== "running" && (
                  <div className={`conn-note ${t.ok ? "ok" : "warn"}`}>
                    {t.ok
                      ? `Ready${t.model ? ` · ${t.model}` : ""}${t.ms ? ` · ${(t.ms / 1000).toFixed(1)}s` : ""}`
                      : t.kind === "auth" && cat?.signIn && cat.family === "subscription"
                        ? `${t.error} — sign in once by running “${cat.signIn}” in a terminal.`
                        : t.error}
                  </div>
                )}
                {open && cat && (
                  <Editor
                    row={r}
                    cat={cat}
                    presets={data?.presets || []}
                    onChange={(p) => change(r.id, p)}
                    onRemove={() => remove(r.id)}
                  />
                )}
              </div>
            );
          })}
        </section>

        <section className="conn-section">
          <h3>Subscriptions</h3>
          <div className="conn-add-grid">
            {subs.map((x) => {
              const added = rows.some((r) => r.kind === x.kind);
              return (
                <button
                  key={x.kind}
                  className="conn-add"
                  disabled={added || !x.installed}
                  title={x.installed ? x.billing : x.installHint}
                  onClick={() => add(x.kind)}
                >
                  <b>{x.name}</b>
                  <span>{added ? "Added" : x.installed ? x.billing : "Not installed"}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="conn-section">
          <h3>API keys and other servers</h3>
          <div className="conn-add-grid">
            {apiKinds.map((c) => (
              <button key={c.kind} className="conn-add" onClick={() => add(c.kind)} title={c.billing}>
                <b>{c.kind === "compatible" ? "Other" : c.vendor === c.name ? c.name : `${c.name} (${c.vendor})`}</b>
                <span>{c.billing}</span>
              </button>
            ))}
          </div>
        </section>

        <p className="conn-foot">
          {data?.store.secure
            ? "Keys are encrypted with this computer's key store and never handed to web pages."
            : "Keys are saved on this computer only and never handed to web pages."}
        </p>
        <div className="row">
          <button className="btn primary" onClick={() => void close()}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function Editor({
  row,
  cat,
  presets,
  onChange,
  onRemove,
}: {
  row: Row;
  cat: CatalogEntry;
  presets: { label: string; baseUrl: string }[];
  onChange: (p: Partial<Row>) => void;
  onRemove: () => void;
}) {
  const [models, setModels] = useState<string[]>([]);
  const [suggested, setSuggested] = useState<string>();
  const [modelNote, setModelNote] = useState("");
  const isApi = cat.family !== "subscription";
  const canList = isApi ? Boolean(row.apiKey || row.hasKey || row.kind === "compatible") : true;

  useEffect(() => {
    if (!canList) return;
    let live = true;
    const timer = setTimeout(() => {
      const { keyHint, hasKey, source, ...draft } = row;
      listModels(draft)
        .then((r) => {
          if (!live) return;
          setModels(r.models);
          setSuggested(r.suggested);
          setModelNote(r.error ? `Couldn't list models: ${r.error}` : "");
        })
        .catch(() => live && setModelNote(""));
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // Re-list when the endpoint or key changes, not on every keystroke elsewhere.
  }, [row.kind, row.baseUrl, row.apiKey, canList]);

  const listId = `models-${row.id}`;
  return (
    <div className="conn-editor">
      {isApi && (
        <label>
          <span>
            API key
            {row.source === "env" && !row.apiKey ? " · from this computer's environment" : ""}
            {cat.keyUrl && (
              <>
                {" · "}
                <a href={cat.keyUrl} target="_blank" rel="noreferrer">
                  get one
                </a>
              </>
            )}
          </span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={row.keyHint ? `Saved ${row.keyHint} — type to replace` : cat.keyPlaceholder || "key"}
            value={row.apiKey || ""}
            onChange={(e) => onChange({ apiKey: e.target.value })}
          />
        </label>
      )}
      {row.kind === "compatible" && (
        <label>
          <span>Server address</span>
          <input
            list={`presets-${row.id}`}
            spellCheck={false}
            value={row.baseUrl || ""}
            placeholder="http://127.0.0.1:11434/v1"
            onChange={(e) => onChange({ baseUrl: e.target.value })}
          />
          <datalist id={`presets-${row.id}`}>
            {presets.map((p) => (
              <option key={p.baseUrl} value={p.baseUrl}>
                {p.label}
              </option>
            ))}
          </datalist>
        </label>
      )}
      <label>
        <span>Model</span>
        <input
          list={listId}
          spellCheck={false}
          value={row.model || ""}
          placeholder={
            suggested
              ? `Newest: ${suggested}`
              : isApi
                ? cat.defaultModel || "pick one"
                : "The app's default"
          }
          onChange={(e) => onChange({ model: e.target.value })}
        />
        <datalist id={listId}>
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        {modelNote && <small>{modelNote}</small>}
      </label>
      {row.kind === "compatible" && (
        <label>
          <span>Name shown in Helix</span>
          <input
            value={row.label || ""}
            placeholder="e.g. Llama on this PC"
            onChange={(e) => onChange({ label: e.target.value })}
          />
        </label>
      )}
      {!isApi && (
        <small>
          Uses {cat.vendor}'s own app, signed in as you: {cat.billing}. If it says you're signed out,
          run “{cat.signIn}” once in a terminal.
        </small>
      )}
      <div className="conn-editor-foot">
        <button className="btn" onClick={onRemove}>
          Remove
        </button>
      </div>
    </div>
  );
}
