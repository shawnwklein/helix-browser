import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchConnections,
  listModels,
  saveConnections,
  testConnection,
  type CatalogEntry,
  type ConnectionDraft,
  type ConnectionsPayload,
  type PublicConnection,
  type Subscription,
  type TestResult,
} from "../lib/client";
import { useHelix } from "../store";

/**
 * AI connections. Every provider is one row with one obvious action:
 * subscriptions have "Turn on", API keys have a key box and "Save key".
 * Every change is saved at once and checked with a one-word request, so the
 * person sees "Working" or the provider's own reason right there.
 */

type Row = PublicConnection;
type Check = TestResult | "running";

function draftOf(r: Row, patch: Partial<ConnectionDraft> = {}): ConnectionDraft {
  return {
    id: r.id,
    kind: r.kind,
    enabled: r.enabled,
    label: r.label,
    baseUrl: r.baseUrl,
    model: r.model,
    command: r.command,
    ...patch,
  };
}

function nid(kind: string) {
  return `${kind}-${Math.random().toString(36).slice(2, 8)}`;
}

function seconds(ms?: number) {
  return ms ? ` · ${(ms / 1000).toFixed(1)}s` : "";
}

export function ConnectionsSheet() {
  const s = useHelix();
  const [data, setData] = useState<ConnectionsPayload | null>(null);
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (!s.settingsOpen) return;
    let live = true;
    setChecks({});
    setProblem("");
    fetchConnections()
      .then((d) => live && setData(d))
      .catch(() => live && setProblem("Helix could not read your saved connections. Close this and try again."));
    return () => {
      live = false;
    };
  }, [s.settingsOpen]);

  useEffect(() => {
    if (!s.settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        useHelix.getState().setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s.settingsOpen]);

  const catalog = useMemo(() => new Map((data?.catalog || []).map((c) => [c.kind, c])), [data]);
  const rows = data?.connections || [];

  /** Save the whole list (in order), one save at a time, then refresh the chrome. */
  const commit = (next: ConnectionDraft[]) => {
    const run = async () => {
      setBusy(true);
      try {
        const d = await saveConnections(next);
        setData(d);
        setProblem("");
        await useHelix.getState().refreshStatus();
        return d;
      } catch {
        setProblem("Helix could not save that change. Try again.");
        return null;
      } finally {
        setBusy(false);
      }
    };
    const p = queue.current.then(run, run);
    queue.current = p.catch(() => {});
    return p;
  };

  const check = async (draft: ConnectionDraft) => {
    setChecks((c) => ({ ...c, [draft.id]: "running" }));
    try {
      const r = await testConnection(draft);
      setChecks((c) => ({ ...c, [draft.id]: r }));
    } catch (err) {
      setChecks((c) => ({ ...c, [draft.id]: { ok: false, error: String((err as Error).message || err) } }));
    }
  };

  const current = () => rows.map((r) => draftOf(r));

  /** Turn a provider on (adding it if new) and check it straight away. */
  const turnOn = async (kind: string, extra: Partial<ConnectionDraft> = {}, id?: string) => {
    const list = current();
    const existing = list.find((r) => (id ? r.id === id : r.kind === kind));
    const draft: ConnectionDraft = existing
      ? { ...existing, ...extra, enabled: true }
      : { id: id || (catalog.get(kind)?.family === "subscription" ? kind : nid(kind)), kind, enabled: true, ...extra };
    const next = existing ? list.map((r) => (r.id === draft.id ? draft : r)) : [...list, draft];
    const saved = await commit(next);
    if (saved) void check({ ...draft, apiKey: undefined });
  };

  const turnOff = (id: string) => {
    setChecks((c) => {
      const { [id]: _, ...rest } = c;
      return rest;
    });
    return commit(current().map((r) => (r.id === id ? { ...r, enabled: false } : r)));
  };

  const update = (id: string, patch: Partial<ConnectionDraft>) =>
    commit(current().map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const remove = (id: string) => commit(current().filter((r) => r.id !== id));

  /** Swap two connections in the saved order. */
  const swap = (a: string, b: string) => {
    const list = current();
    const i = list.findIndex((r) => r.id === a);
    const j = list.findIndex((r) => r.id === b);
    if (i < 0 || j < 0) return;
    [list[i], list[j]] = [list[j], list[i]];
    return commit(list);
  };

  if (!s.settingsOpen) return null;

  const active = rows.filter((r) => r.enabled && (r.family === "subscription" || r.hasKey || r.kind === "compatible"));
  const subs = data?.subscriptions || [];
  const apiKinds = (data?.catalog || []).filter((c) => c.family === "api");
  const servers = rows.filter((r) => r.kind === "compatible");

  return (
    <div
      className="modal-back"
      onMouseDown={(e) => e.target === e.currentTarget && useHelix.getState().setSettingsOpen(false)}
    >
      <div className="modal connections" role="dialog" aria-label="Connect your AI">
        <div className="pane-kicker">Settings</div>
        <h2>Connect your AI</h2>
        <p>
          Turn on a subscription you already pay for, or paste an API key. You can use several: Helix asks them in
          order and moves on when one runs out or is signed out.
        </p>
        {problem && <div className="err">{problem}</div>}

        <div className={`conn-order${active.length ? "" : " empty"}`} aria-live="polite">
          <span className="conn-order-label">Answers come from</span>
          {active.length === 0 ? (
            <span className="conn-order-none">nothing yet — Helix is showing demo answers</span>
          ) : (
            <ol>
              {active.map((r, i) => (
                <li key={r.id}>
                  <b>{i + 1}</b>
                  <span className="conn-order-name">{r.name}</span>
                  <span className="conn-order-kind">
                    {r.family === "subscription" ? "subscription" : r.kind === "compatible" ? "server" : "API key"}
                  </span>
                  {active.length > 1 && (
                    <span className="conn-order-move">
                      <button
                        aria-label={`Ask ${r.name} earlier`}
                        title="Ask earlier"
                        disabled={i === 0 || busy}
                        onClick={() => swap(r.id, active[i - 1].id)}
                      >
                        ↑
                      </button>
                      <button
                        aria-label={`Ask ${r.name} later`}
                        title="Ask later"
                        disabled={i === active.length - 1 || busy}
                        onClick={() => swap(r.id, active[i + 1].id)}
                      >
                        ↓
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>

        <section className="conn-section">
          <h3>Subscriptions</h3>
          <p className="conn-section-note">Uses the company's own app on this computer, signed in as you. No key needed.</p>
          {subs.map((sub) => (
            <SubscriptionRow
              key={sub.kind}
              sub={sub}
              cat={catalog.get(sub.kind)}
              row={rows.find((r) => r.kind === sub.kind)}
              check={checks[sub.kind]}
              busy={busy}
              onOn={() => turnOn(sub.kind)}
              onOff={() => turnOff(sub.kind)}
              onCheck={(r) => check(draftOf(r))}
            />
          ))}
        </section>

        <section className="conn-section">
          <h3>API keys</h3>
          <p className="conn-section-note">Pay-as-you-go credits from each company's developer site.</p>
          {apiKinds.map((cat) => {
            const row = rows.find((r) => r.kind === cat.kind);
            return (
              <ApiRow
                key={cat.kind}
                cat={cat}
                row={row}
                check={row ? checks[row.id] : undefined}
                busy={busy}
                onSaveKey={(key) => turnOn(cat.kind, { apiKey: key }, row?.id)}
                onOn={() => row && turnOn(cat.kind, {}, row.id)}
                onOff={() => row && turnOff(row.id)}
                onRemove={() => row && remove(row.id)}
                onModel={(model) => row && update(row.id, { model })}
                onCheck={() => row && check(draftOf(row))}
              />
            );
          })}
        </section>

        <section className="conn-section">
          <h3>Your own server</h3>
          <p className="conn-section-note">
            Ollama or LM Studio on this computer, or any OpenAI-compatible service (DeepSeek, Groq, Mistral…).
          </p>
          {servers.map((row) => (
            <ServerRow
              key={row.id}
              row={row}
              presets={data?.presets || []}
              check={checks[row.id]}
              busy={busy}
              onSave={(patch) => turnOn("compatible", patch, row.id)}
              onOn={() => turnOn("compatible", {}, row.id)}
              onOff={() => turnOff(row.id)}
              onRemove={() => remove(row.id)}
              onCheck={() => check(draftOf(row))}
            />
          ))}
          <ServerRow
            key={`new-${servers.length}`}
            presets={data?.presets || []}
            busy={busy}
            onSave={(patch) => turnOn("compatible", patch, nid("compatible"))}
          />
        </section>

        <p className="conn-foot">
          {data?.store.secure
            ? "Keys are encrypted with this computer's key store and never handed to web pages. Changes save as you make them."
            : "Keys are saved on this computer only and never handed to web pages. Changes save as you make them."}
        </p>
        <div className="row">
          <button className="btn primary" onClick={() => useHelix.getState().setSettingsOpen(false)}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function CheckLine({ check, signIn }: { check?: Check; signIn?: string }) {
  if (!check) return null;
  if (check === "running") return <div className="conn-check running">Checking…</div>;
  if (check.ok)
    return (
      <div className="conn-check ok">
        Working{check.model ? ` · ${check.model}` : ""}
        {seconds(check.ms)}
      </div>
    );
  const hint =
    check.kind === "auth" && signIn ? ` Sign in once by running “${signIn}” in a terminal, then press Check again.` : "";
  return (
    <div className="conn-check bad">
      {check.error}
      {hint}
    </div>
  );
}

function SubscriptionRow({
  sub,
  cat,
  row,
  check,
  busy,
  onOn,
  onOff,
  onCheck,
}: {
  sub: Subscription;
  cat?: CatalogEntry;
  row?: Row;
  check?: Check;
  busy: boolean;
  onOn: () => void;
  onOff: () => void;
  onCheck: (r: Row) => void;
}) {
  const on = Boolean(row?.enabled);
  return (
    <div className={`conn-row${on ? " on" : ""}${sub.installed ? "" : " missing"}`} data-kind={sub.kind}>
      <div className="conn-main">
        <div className="conn-who">
          <b>{sub.name}</b>
          <span>{sub.billing}</span>
        </div>
        <div className="conn-state">
          {!sub.installed ? (
            <span className="conn-badge">Not installed</span>
          ) : on ? (
            <span className="conn-badge on">On</span>
          ) : (
            <span className="conn-badge found">Found on this computer</span>
          )}
        </div>
        <div className="conn-actions">
          {on && row && (
            <button onClick={() => onCheck(row)} disabled={check === "running"}>
              Check again
            </button>
          )}
          {on ? (
            <button onClick={onOff} disabled={busy}>
              Turn off
            </button>
          ) : sub.installed ? (
            <button className="go" onClick={onOn} disabled={busy}>
              Turn on
            </button>
          ) : null}
        </div>
      </div>
      {!sub.installed && <div className="conn-check">{sub.installHint}</div>}
      {on && <CheckLine check={check} signIn={cat?.signIn} />}
    </div>
  );
}

function ApiRow({
  cat,
  row,
  check,
  busy,
  onSaveKey,
  onOn,
  onOff,
  onRemove,
  onModel,
  onCheck,
}: {
  cat: CatalogEntry;
  row?: Row;
  check?: Check;
  busy: boolean;
  onSaveKey: (key: string) => void;
  onOn: () => void;
  onOff: () => void;
  onRemove: () => void;
  onModel: (model: string) => void;
  onCheck: () => void;
}) {
  const [key, setKey] = useState("");
  const [changing, setChanging] = useState(false);
  const hasKey = Boolean(row?.hasKey);
  const on = Boolean(row?.enabled && hasKey);
  const showKeyBox = !hasKey || changing;
  const save = () => {
    const k = key.trim();
    if (!k) return;
    onSaveKey(k);
    setKey("");
    setChanging(false);
  };
  const title = cat.vendor === cat.name ? cat.name : `${cat.name} (${cat.vendor})`;
  return (
    <div className={`conn-row${on ? " on" : ""}`} data-kind={cat.kind}>
      <div className="conn-main">
        <div className="conn-who">
          <b>{title}</b>
          <span>
            {cat.billing}
            {cat.x ? " · includes X search" : ""}
          </span>
        </div>
        <div className="conn-state">
          {on ? <span className="conn-badge on">On</span> : hasKey ? <span className="conn-badge">Off</span> : null}
        </div>
        <div className="conn-actions">
          {hasKey && !changing && on && (
            <button onClick={onCheck} disabled={check === "running"}>
              Check again
            </button>
          )}
          {hasKey && !changing && (
            <button onClick={() => setChanging(true)}>{row?.source === "env" ? "Use another key" : "Change key"}</button>
          )}
          {hasKey &&
            !changing &&
            (on ? (
              <button onClick={onOff} disabled={busy}>
                Turn off
              </button>
            ) : (
              <button className="go" onClick={onOn} disabled={busy}>
                Turn on
              </button>
            ))}
        </div>
      </div>
      {showKeyBox && (
        <form
          className="conn-key"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label={`${title} API key`}
            placeholder={`Paste your ${cat.vendor} API key${cat.keyPlaceholder ? ` (${cat.keyPlaceholder})` : ""}`}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <button className="go" type="submit" disabled={!key.trim() || busy}>
            Save key
          </button>
          {changing && (
            <button type="button" onClick={() => setChanging(false)}>
              Cancel
            </button>
          )}
          {cat.keyUrl && (
            <a href={cat.keyUrl} target="_blank" rel="noreferrer">
              Get a key
            </a>
          )}
        </form>
      )}
      {hasKey && !changing && row && (
        <div className="conn-detail">
          <span>{row.source === "env" ? "Key from this computer's environment" : `Key ${row.keyHint || "saved"}`}</span>
          <ModelPicker row={row} onModel={onModel} defaultModel={cat.defaultModel} />
          {row.source !== "env" && (
            <button className="conn-link" onClick={onRemove} disabled={busy}>
              Remove key
            </button>
          )}
        </div>
      )}
      {on && <CheckLine check={check} />}
    </div>
  );
}

function ModelPicker({
  row,
  onModel,
  defaultModel,
}: {
  row: Row;
  onModel: (m: string) => void;
  defaultModel?: string;
}) {
  const [value, setValue] = useState(row.model || "");
  const [models, setModels] = useState<string[]>([]);
  const [suggested, setSuggested] = useState<string>();
  useEffect(() => setValue(row.model || ""), [row.model]);
  useEffect(() => {
    let live = true;
    listModels(draftOf(row))
      .then((r) => {
        if (!live) return;
        setModels(r.models);
        setSuggested(r.suggested);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [row.id, row.keyHint, row.baseUrl]);
  const listId = `models-${row.id}`;
  const commitModel = () => {
    if ((row.model || "") !== value.trim()) onModel(value.trim());
  };
  return (
    <label className="conn-model">
      Model
      <input
        list={listId}
        spellCheck={false}
        value={value}
        placeholder={suggested ? `newest: ${suggested}` : defaultModel || "default"}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commitModel}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitModel();
          }
        }}
      />
      <datalist id={listId}>
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
    </label>
  );
}

function ServerRow({
  row,
  presets,
  check,
  busy,
  onSave,
  onOn,
  onOff,
  onRemove,
  onCheck,
}: {
  row?: Row;
  presets: { label: string; baseUrl: string }[];
  check?: Check;
  busy: boolean;
  onSave: (patch: Partial<ConnectionDraft>) => void;
  onOn?: () => void;
  onOff?: () => void;
  onRemove?: () => void;
  onCheck?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [baseUrl, setBaseUrl] = useState(row?.baseUrl || presets[0]?.baseUrl || "");
  const [model, setModel] = useState(row?.model || "");
  const [label, setLabel] = useState(row?.label || "");
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [listNote, setListNote] = useState("");

  useEffect(() => {
    if (!baseUrl && presets[0]) setBaseUrl(presets[0].baseUrl);
  }, [presets.length]);

  useEffect(() => {
    if (!open || !/^https?:\/\/.+/.test(baseUrl)) return;
    let live = true;
    const t = setTimeout(() => {
      listModels({ id: row?.id || "draft-server", kind: "compatible", enabled: true, baseUrl, apiKey: key || undefined })
        .then((r) => {
          if (!live) return;
          setModels(r.models);
          setListNote(r.error ? `Couldn't reach it yet: ${r.error}` : r.models.length ? "" : "It listed no models.");
          if (!model && r.models[0]) setModel(r.models[0]);
        })
        .catch(() => {});
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, baseUrl, key]);

  if (!row && !open) {
    return (
      <div className="conn-row add">
        <div className="conn-main">
          <div className="conn-who">
            <b>Add a server</b>
            <span>Ollama, LM Studio, DeepSeek, Groq, Mistral, Together…</span>
          </div>
          <div className="conn-actions">
            <button className="go" onClick={() => setOpen(true)}>
              Add
            </button>
          </div>
        </div>
      </div>
    );
  }

  const on = Boolean(row?.enabled);
  const listId = `server-models-${row?.id || "new"}`;
  return (
    <div className={`conn-row${on ? " on" : ""}`} data-kind="compatible">
      {row && (
        <div className="conn-main">
          <div className="conn-who">
            <b>{row.name}</b>
            <span>
              {row.baseUrl}
              {row.model ? ` · ${row.model}` : ""}
            </span>
          </div>
          <div className="conn-state">
            {on ? <span className="conn-badge on">On</span> : <span className="conn-badge">Off</span>}
          </div>
          <div className="conn-actions">
            {on && (
              <button onClick={onCheck} disabled={check === "running"}>
                Check again
              </button>
            )}
            <button onClick={() => setOpen((v) => !v)}>{open ? "Close" : "Edit"}</button>
            {on ? (
              <button onClick={onOff} disabled={busy}>
                Turn off
              </button>
            ) : (
              <button className="go" onClick={onOn} disabled={busy}>
                Turn on
              </button>
            )}
          </div>
        </div>
      )}
      {open && (
        <form
          className="conn-server"
          onSubmit={(e) => {
            e.preventDefault();
            if (!baseUrl.trim() || !model.trim()) return;
            onSave({
              baseUrl: baseUrl.trim(),
              model: model.trim(),
              label: label.trim() || undefined,
              ...(key.trim() ? { apiKey: key.trim() } : {}),
            });
            setOpen(false);
            setKey("");
          }}
        >
          <label>
            Address
            <input
              list={`presets-${row?.id || "new"}`}
              spellCheck={false}
              aria-label="Server address"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <datalist id={`presets-${row?.id || "new"}`}>
              {presets.map((p) => (
                <option key={p.baseUrl} value={p.baseUrl}>
                  {p.label}
                </option>
              ))}
            </datalist>
          </label>
          <label>
            Model
            <input
              list={listId}
              spellCheck={false}
              aria-label="Server model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
            <datalist id={listId}>
              {models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>
          <label>
            Name in Helix
            <input
              aria-label="Server name"
              placeholder="e.g. Llama on this PC"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <label>
            Key (if it needs one)
            <input
              type="password"
              autoComplete="off"
              aria-label="Server key"
              placeholder={row?.hasKey ? `saved ${row.keyHint}` : "none"}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          {listNote && <small>{listNote}</small>}
          <div className="conn-server-foot">
            {row ? (
              <button type="button" className="conn-link" onClick={onRemove} disabled={busy}>
                Remove
              </button>
            ) : (
              <button type="button" onClick={() => setOpen(false)}>
                Cancel
              </button>
            )}
            <button className="go" type="submit" disabled={!baseUrl.trim() || !model.trim() || busy}>
              {row ? "Save" : "Save and turn on"}
            </button>
          </div>
        </form>
      )}
      {on && !open && <CheckLine check={check} />}
    </div>
  );
}
