import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { ConfirmButton, Icon, PageHeader, Skeleton, toast, toastError } from "../components/ui";
import type { Channel, ChannelFilter } from "../types";

export default function ChannelsPage() {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [newId, setNewId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.listChannels()
    .then((r) => { setChannels(r.channels); setLoadError(""); })
    .catch((e) => setLoadError((e as Error).message)), []);
  useEffect(() => { load(); }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    // Accept a bare ID or a /channel/UC… link. The server stores whatever it's sent, so check here.
    const id = newId.trim().match(/(?:^|\/channel\/)(UC[\w-]{20,})/)?.[1];
    if (!id) {
      setError("Enter a channel ID starting with UC, or a youtube.com/channel/UC… link. For @handles, use the browser extension.");
      return;
    }
    setError("");
    setBusy(true);
    try {
      await api.addChannel(id, newTitle.trim() || undefined);
      setNewId(""); setNewTitle("");
      toast("Channel added. New uploads will be summarized.");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Channels" sub="New uploads from these channels are summarized automatically." />

      <section className="card">
        <form className="add-channel" onSubmit={add}>
          <label className="field">
            <span className="label">Channel ID or link</span>
            <input placeholder="UC…" value={newId} aria-invalid={!!error} aria-describedby="add-channel-help"
                   autoComplete="off" spellCheck={false} onChange={(e) => setNewId(e.target.value)} />
          </label>
          <label className="field">
            <span className="label">Label (optional)</span>
            <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
          </label>
          <button className="primary" disabled={!newId.trim() || busy}>{busy ? "Adding…" : "Add channel"}</button>
        </form>
        <p id="add-channel-help" className={error ? "error" : "muted"} role={error ? "alert" : undefined} style={{ marginTop: 10 }}>
          {error || "The browser extension can add the channel you’re viewing in one click."}
        </p>
      </section>

      {loadError && <div className="notice bad" role="alert">Couldn’t load channels: {loadError}</div>}
      {!channels && !loadError && <Skeleton rows={3} />}
      {channels?.length === 0 && (
        <div className="empty"><strong>No channels yet</strong>Add one above to start getting summaries of its new uploads.</div>
      )}
      {channels?.map((c) => <ChannelCard key={c.channel_id} channel={c} onRemoved={load} />)}
    </>
  );
}

function ChannelCard({ channel, onRemoved }: { channel: Channel; onRemoved: () => void }) {
  const [filters, setFilters] = useState<ChannelFilter[] | null>(null);
  const [value, setValue] = useState("");
  const [action, setAction] = useState("include");
  const name = channel.title ?? channel.channel_name ?? channel.channel_id;

  const load = useCallback(() => api.listFilters(channel.channel_id).then((r) => setFilters(r.filters)).catch(toastError), [channel.channel_id]);
  useEffect(() => { load(); }, [load]);

  async function addFilter(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api.addFilter(channel.channel_id, value.trim(), action);
      setValue("");
      load();
    } catch (err) {
      toastError(err);
    }
  }

  return (
    <section className="card">
      <div className="row between">
        <div>
          <h2>{name}</h2>
          {channel.channel_name && channel.channel_name !== name && <div className="muted">{channel.channel_name}</div>}
          <div className="channel-id">{channel.channel_id}</div>
        </div>
        <ConfirmButton
          confirm="Remove channel and its filters?"
          onConfirm={() => api.removeChannel(channel.channel_id).then(() => { toast(`Removed ${name}.`); onRemoved(); }).catch(toastError)}
        >
          Remove
        </ConfirmButton>
      </div>

      {filters && (
        <div className="filter-list">
          {filters.length === 0 && <span className="muted">Every upload is summarized.</span>}
          {filters.map((f) => (
            <span key={f.id} className={`pill ${f.action === "exclude" ? "bad" : "good"}`}>
              {f.action === "exclude" ? "Skip" : "Only"} titles with “{f.value}”
              <button className="ghost icon-btn" aria-label={`Remove filter “${f.value}”`} title="Remove filter"
                      onClick={() => api.removeFilter(f.id).then(load).catch(toastError)}>
                <Icon name="close" />
              </button>
            </span>
          ))}
        </div>
      )}

      <details className="filter-form">
        <summary>Add a title filter</summary>
        <form className="row" onSubmit={addFilter}>
          <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="Filter type">
            <option value="include">Only summarize titles with</option>
            <option value="exclude">Skip titles with</option>
          </select>
          <input className="grow" placeholder="Word or phrase" aria-label="Word or phrase" value={value} onChange={(e) => setValue(e.target.value)} />
          <button disabled={!value.trim()}>Add filter</button>
        </form>
      </details>
    </section>
  );
}
