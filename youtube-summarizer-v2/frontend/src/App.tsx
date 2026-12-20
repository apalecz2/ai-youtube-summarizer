import { useEffect, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { api } from "./api";
import Login from "./components/Login";
import StatusBar from "./components/StatusBar";
import SummariesPage from "./pages/SummariesPage";
import VideoPage from "./pages/VideoPage";
import LibraryPage from "./pages/LibraryPage";
import ChannelsPage from "./pages/ChannelsPage";
import SystemPage from "./pages/SystemPage";
import SettingsPage from "./pages/SettingsPage";

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [loginRequired, setLoginRequired] = useState(true);

  useEffect(() => {
    api.me().then((r) => {
      setLoginRequired(r.login_required);
      setAuthed(r.authenticated);
    }).catch(() => setAuthed(false));
  }, []);

  if (authed === null) return <div className="app"><p className="muted">Loading…</p></div>;
  if (!authed) return <Login onLogin={() => setAuthed(true)} />;

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">▶ Summarizer</span>
        <nav>
          <NavLink to="/" end>Summaries</NavLink>
          <NavLink to="/library">Library</NavLink>
          <NavLink to="/channels">Channels</NavLink>
          <NavLink to="/system">System</NavLink>
          <NavLink to="/settings">Settings</NavLink>
        </nav>
        <span className="spacer" />
        {loginRequired && <button onClick={() => api.logout().then(() => setAuthed(false))}>Log out</button>}
      </header>

      <StatusBar />

      <Routes>
        <Route path="/" element={<SummariesPage />} />
        <Route path="/videos/:id" element={<VideoPage />} />
        <Route path="/library" element={<LibraryPage />} />
        <Route path="/search" element={<LegacySearchRedirect />} />
        <Route path="/channels" element={<ChannelsPage />} />
        <Route path="/system" element={<SystemPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Routes>
    </div>
  );
}

/** Old /search?q=… links land in the Library with the same query. */
function LegacySearchRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/library${search}`} replace />;
}
