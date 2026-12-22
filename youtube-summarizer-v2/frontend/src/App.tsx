import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigationType } from "react-router-dom";
import { api } from "./api";
import Login from "./components/Login";
import StatusBar from "./components/StatusBar";
import { PageHeader, Toaster, toastError } from "./components/ui";
import SummariesPage from "./pages/SummariesPage";
import VideoPage from "./pages/VideoPage";
import LibraryPage from "./pages/LibraryPage";
import ChannelsPage from "./pages/ChannelsPage";
import SystemPage from "./pages/SystemPage";
import SettingsPage from "./pages/SettingsPage";

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [loginRequired, setLoginRequired] = useState(true);
  const [offline, setOffline] = useState(false);
  const { pathname } = useLocation();
  const navType = useNavigationType();

  const checkAuth = useCallback(() => {
    setOffline(false);
    api.me().then((r) => {
      setLoginRequired(r.login_required);
      setAuthed(r.authenticated);
    }).catch(() => setOffline(true));
  }, []);
  useEffect(checkAuth, [checkAuth]);

  useEffect(() => {
    const onExpired = () => setAuthed(false);
    window.addEventListener("unauthorized", onExpired);
    return () => window.removeEventListener("unauthorized", onExpired);
  }, []);

  // New pages open at the top; Back/Forward keeps the browser's own position.
  useEffect(() => { if (navType !== "POP") window.scrollTo(0, 0); }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  if (offline) {
    return (
      <div className="center-page">
        <h1>Can’t reach the server</h1>
        <p className="muted">The summarizer isn’t responding. Check that it’s running and that you’re on the right network.</p>
        <button className="primary" onClick={checkAuth}>Try again</button>
      </div>
    );
  }
  if (authed === null) return <div className="center-page muted" role="status">Loading…</div>;
  if (!authed) return <Login onLogin={() => setAuthed(true)} />;

  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="brand"><img src="/favicon.svg" alt="" width="24" height="24" />Summarizer</Link>
          <nav aria-label="Main">
            <NavLink to="/" end>Summaries</NavLink>
            <NavLink to="/library">Library</NavLink>
            <NavLink to="/channels">Channels</NavLink>
            <NavLink to="/system">System</NavLink>
            <NavLink to="/settings">Settings</NavLink>
          </nav>
          <span className="spacer" />
          <StatusBar />
          {loginRequired && (
            <button className="ghost" onClick={() => api.logout().then(() => setAuthed(false)).catch(toastError)}>Log out</button>
          )}
        </div>
      </header>

      <main id="main" className="app" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<SummariesPage />} />
          <Route path="/videos/:id" element={<VideoPage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/search" element={<LegacySearchRedirect />} />
          <Route path="/channels" element={<ChannelsPage />} />
          <Route path="/system" element={<SystemPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<PageHeader title="Page not found" sub={<>There’s nothing at this address. <Link to="/">Go to Summaries</Link></>} />} />
        </Routes>
      </main>
      <Toaster />
    </>
  );
}

/** Old /search?q=… links land in the Library with the same query. */
function LegacySearchRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/library${search}`} replace />;
}
