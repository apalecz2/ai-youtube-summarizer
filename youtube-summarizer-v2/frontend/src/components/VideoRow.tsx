import { Link } from "react-router-dom";
import { fmtAgo, fmtDate, fmtDuration } from "../util";

/** One summarized video in a list (Summaries and Library). */
export default function VideoRow({ item, to, state, title, meta, aside, children }: {
  item: { video_id: string; title: string | null; channel_name: string | null; duration: number | null; created_at: number };
  to: string;
  state?: unknown;
  title?: React.ReactNode;
  meta?: React.ReactNode;
  aside?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <Link to={to} state={state} className="card video-row">
      <span className="thumb">
        <img src={`https://i.ytimg.com/vi/${item.video_id}/mqdefault.jpg`} alt="" loading="lazy" />
        {item.duration ? <span className="duration">{fmtDuration(item.duration)}</span> : null}
      </span>
      <div className="video-body">
        <div className="video-head">
          <h3>{title ?? item.title ?? item.video_id}</h3>
          {aside}
        </div>
        <div className="muted meta">
          <span>{item.channel_name ?? "Unknown channel"}</span>
          <span title={fmtDate(item.created_at)}>Summarized {fmtAgo(item.created_at)}</span>
          {meta}
        </div>
        {children}
      </div>
    </Link>
  );
}
