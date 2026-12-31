"use client";

import { useState, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams?.get("token") || "";

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSuccessMsg("");

    if (!token) {
      setError("Password reset token is missing or invalid.");
      return;
    }

    if (password.length < 10) {
      setError("Password must be at least 10 characters long.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to reset password.");
      }

      setSuccessMsg(data.message || "Password reset successful. Redirecting to login...");
      setPassword("");
      setConfirmPassword("");
      setTimeout(() => {
        router.push("/admin/login");
      }, 1800);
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
          🔑
        </div>
        <h2 className="text-xl sm:text-2xl font-black text-[#102F6B] tracking-tight">
          Set New Admin Password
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

          {!token ? (
            <div className="space-y-4 text-center">
              <p className="text-xs text-red-700 font-medium">
                No reset token was found in this URL. Please request a new password reset link from the login page.
              </p>
              <Link
                href="/admin/login"
                className="btn-primary inline-flex px-4 py-2 text-xs font-bold"
              >
                Return to Admin Login →
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#263449] mb-1">
                  New Password (minimum 10 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter at least 10 characters"
                  className="w-full px-3 py-2 text-xs sm:text-sm rounded border border-[#F0E5D5] bg-white focus:border-[#102F6B] focus:ring-2 focus:ring-[#102F6B]/15 outline-hidden font-medium text-[#263449]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#263449] mb-1">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  className="w-full px-3 py-2 text-xs sm:text-sm rounded border border-[#F0E5D5] bg-white focus:border-[#102F6B] focus:ring-2 focus:ring-[#102F6B]/15 outline-hidden font-medium text-[#263449]"
                />
              </div>

              <button
                type="submit"
                disabled={loading || Boolean(successMsg)}
                className="btn-primary w-full py-2.5 text-xs sm:text-sm shadow-xs disabled:opacity-50 cursor-pointer"
              >
                {loading ? "Updating password..." : "Reset Password →"}
              </button>
            </form>
          )}

          <div className="mt-6 pt-4 border-t border-[#F0E5D5] flex items-center justify-between text-[11px] text-[#64748B]">
            <Link href="/admin/login" className="hover:text-[#F26A21] text-[#102F6B] underline font-medium">
              ← Back to Admin Login
            </Link>
            <span className="text-[#64748B]">alokworld.in</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AdminResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#FFFCF5] flex items-center justify-center text-xs text-[#64748B]">
          Loading reset portal...
        </div>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
