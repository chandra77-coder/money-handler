import React, { useEffect, useState } from "react";
import {
  cloudConfigured, cloudReady, watchAuth, startCloud,
  signIn, signUp, resetPassword, friendlyAuthError,
} from "./cloud";

const bg = "linear-gradient(160deg,#0F3D3A 0%,#14685E 100%)";
const box = {
  minHeight: "100vh", background: bg, display: "flex", alignItems: "center",
  justifyContent: "center", padding: 20, boxSizing: "border-box",
  fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
};
const card = {
  width: "100%", maxWidth: 400, background: "#fff", borderRadius: 20,
  padding: "28px 22px", boxShadow: "0 12px 40px rgba(0,0,0,.25)", boxSizing: "border-box",
};
const input = {
  width: "100%", boxSizing: "border-box", padding: "13px 14px", fontSize: 16,
  border: "1.5px solid #D5E2DF", borderRadius: 12, marginBottom: 12, outline: "none",
  background: "#F7FAF9", color: "#10302C",
};
const btn = {
  width: "100%", padding: "14px", fontSize: 16, fontWeight: 700, border: "none",
  borderRadius: 12, background: "linear-gradient(135deg,#14B8A6,#0F766E)", color: "#fff",
  cursor: "pointer",
};
const link = {
  background: "none", border: "none", color: "#0F766E", fontSize: 14,
  fontWeight: 600, cursor: "pointer", padding: 6,
};

function Splash({ text }) {
  return (
    <div style={{ ...box, flexDirection: "column", color: "#fff" }}>
      <div style={{ fontSize: 44, marginBottom: 10 }}>💰</div>
      <div style={{ fontSize: 15, opacity: 0.9 }}>{text}</div>
    </div>
  );
}

// If Firebase isn't set up yet, behave exactly like the old local-only app.
export default function AuthGate({ children }) {
  if (!cloudConfigured || !cloudReady) return children;
  return <Gate>{children}</Gate>;
}

function Gate({ children }) {
  const [phase, setPhase] = useState("loading"); // loading | signedOut | syncing | ready
  const [mode, setMode] = useState("signin");    // signin | signup | reset
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const unsub = watchAuth(async (user) => {
      if (!user) { setPhase("signedOut"); return; }
      setPhase("syncing");
      try { await startCloud(user); } catch (e) { console.warn(e); }
      setPhase("ready");
    });
    return unsub;
  }, []);

  if (phase === "loading") return <Splash text="Starting…" />;
  if (phase === "syncing") return <Splash text="Syncing your data…" />;
  if (phase === "ready") return children;

  const submit = async () => {
    setErr(""); setInfo("");
    const e = email.trim();
    if (!e) { setErr("Please enter your email."); return; }
    try {
      setBusy(true);
      if (mode === "reset") {
        await resetPassword(e);
        setInfo("Reset link sent. Check your email (also the spam folder).");
      } else if (mode === "signup") {
        if (pw.length < 6) { setErr("Password must be at least 6 characters."); return; }
        if (pw !== pw2) { setErr("The two passwords don't match."); return; }
        await signUp(e, pw); // onAuthStateChanged takes over from here
      } else {
        if (!pw) { setErr("Please enter your password."); return; }
        await signIn(e, pw);
      }
    } catch (ex) {
      setErr(friendlyAuthError(ex));
    } finally {
      setBusy(false);
    }
  };

  const title = mode === "signup" ? "Create your account" : mode === "reset" ? "Reset password" : "Welcome back";
  const sub = mode === "signup"
    ? "Your data will be saved safely online and appear on all your devices."
    : mode === "reset" ? "We'll email you a link to set a new password."
    : "Sign in to see your data on this device.";

  return (
    <div style={box}>
      <div style={card}>
        <div style={{ textAlign: "center", marginBottom: 18 }}>
          <div style={{ fontSize: 40 }}>💰</div>
          <div style={{ fontSize: 22, fontWeight: 800, color: "#10302C", marginTop: 4 }}>MoneyMate</div>
          <div style={{ fontSize: 17, fontWeight: 700, color: "#10302C", marginTop: 14 }}>{title}</div>
          <div style={{ fontSize: 13, color: "#5B7A75", marginTop: 4, lineHeight: 1.4 }}>{sub}</div>
        </div>

        <input style={input} type="email" inputMode="email" autoComplete="email"
          placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()} />
        {mode !== "reset" && (
          <input style={input} type="password"
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && mode === "signin" && submit()} />
        )}
        {mode === "signup" && (
          <input style={input} type="password" autoComplete="new-password"
            placeholder="Confirm password" value={pw2} onChange={(e) => setPw2(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()} />
        )}

        {err && <div style={{ color: "#C0392B", fontSize: 13, marginBottom: 10 }}>{err}</div>}
        {info && <div style={{ color: "#1E8E5A", fontSize: 13, marginBottom: 10 }}>{info}</div>}

        <button style={{ ...btn, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={submit}>
          {busy ? "Please wait…" : mode === "signup" ? "Create account" : mode === "reset" ? "Send reset link" : "Sign in"}
        </button>

        <div style={{ textAlign: "center", marginTop: 12 }}>
          {mode === "signin" && (
            <>
              <button style={link} onClick={() => { setMode("signup"); setErr(""); setInfo(""); }}>Create account</button>
              <span style={{ color: "#B0C4C0" }}>·</span>
              <button style={link} onClick={() => { setMode("reset"); setErr(""); setInfo(""); }}>Forgot password?</button>
            </>
          )}
          {mode !== "signin" && (
            <button style={link} onClick={() => { setMode("signin"); setErr(""); setInfo(""); }}>← Back to sign in</button>
          )}
        </div>
      </div>
    </div>
  );
}
