"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function AdminLoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState("login"); // "login" | "forgot"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSuccessMsg("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Authentication failed. Please verify your credentials.");

      router.push("/admin");
      router.refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleForgotSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSuccessMsg("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to submit password reset request.");

      setSuccessMsg(
        data.message ||
          "If an administrator account exists for that email address, a password reset link has been sent."
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FFFCF5] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 text-[#263449]">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
        <div className="w-13 h-13 mx-auto rounded-full bg-[#102F6B] text-white border-2 border-[#F26A21] flex items-center justify-center font-bold text-2xl shadow-xs mb-3">
          🏛️
        </div>
        <h2 className="text-xl sm:text-2xl font-black text-[#102F6B] tracking-tight">
          {mode === "login" ? "Admin Control Portal Login" : "Reset Admin Password"}
        </h2>
        <p className="mt-1 text-xs text-[#64748B]">
          Akhil Bhartiya Samaj Directory • alokworld.in
        </p>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 shadow-xs rounded-lg border border-[#F0E5D5]">
          {error && (
            <div className="mb-4 p-3 bg-red-50 text-red-700 text-xs rounded border border-red-200 font-medium">
              {error}
            </div>
          )}

          {successMsg && (
            <div className="mb-4 p-3 bg-emerald-50 text-emerald-800 text-xs rounded border border-emerald-200 font-medium">
              {successMsg}
            </div>
          )}

          {mode === "login" ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#263449] mb-1">
                  Administrator Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@alokworld.in"
                  className="w-full px-3 py-2 text-xs sm:text-sm rounded border border-[#F0E5D5] bg-white focus:border-[#102F6B] focus:ring-2 focus:ring-[#102F6B]/15 outline-hidden font-medium text-[#263449]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-[#263449]">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("forgot");
                      setError("");
                      setSuccessMsg("");
                    }}
                    className="text-[11px] font-semibold text-[#102F6B] hover:text-[#F26A21] underline cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                </div>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full px-3 py-2 text-xs sm:text-sm rounded border border-[#F0E5D5] bg-white focus:border-[#102F6B] focus:ring-2 focus:ring-[#102F6B]/15 outline-hidden font-medium text-[#263449]"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="btn-primary w-full py-2.5 text-xs sm:text-sm shadow-xs disabled:opacity-50 cursor-pointer"
              >
                {loading ? "Authenticating credentials..." : "Sign in to Admin Dashboard →"}
              </button>
            </form>
          ) : (
            <form onSubmit={handleForgotSubmit} className="space-y-4">
              <p className="text-xs text-[#55657E] leading-relaxed">
                Enter your administrator email address. If an account exists, we will send a 15-minute password reset link.
              </p>

              <div>
                <label className="block text-xs font-semibold text-[#263449] mb-1">
                  Administrator Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@alokworld.in"
                  className="w-full px-3 py-2 text-xs sm:text-sm rounded border border-[#F0E5D5] bg-white focus:border-[#102F6B] focus:ring-2 focus:ring-[#102F6B]/15 outline-hidden font-medium text-[#263449]"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="btn-primary w-full py-2.5 text-xs sm:text-sm shadow-xs disabled:opacity-50 cursor-pointer"
              >
                {loading ? "Sending reset link..." : "Send Password Reset Link →"}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setError("");
                  setSuccessMsg("");
                }}
                className="w-full text-center text-xs font-semibold text-[#102F6B] hover:text-[#F26A21] underline cursor-pointer pt-1"
              >
                ← Back to Admin Sign In
              </button>
            </form>
          )}

          <div className="mt-6 pt-4 border-t border-[#F0E5D5] flex items-center justify-between text-[11px] text-[#64748B]">
            <Link href="/" className="hover:text-[#F26A21] text-[#102F6B] underline font-medium">
              ← Return to Main Directory
            </Link>
            <span className="text-[#64748B]">alokworld.in</span>
          </div>
        </div>
      </div>
    </div>
  );
}
