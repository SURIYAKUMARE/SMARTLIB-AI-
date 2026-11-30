"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Library, Lock, Mail, UserPlus, AlertCircle, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export default function LoginPage() {
  const router = useRouter();
  const configured = isSupabaseConfigured();

  const [mode, setMode] = React.useState<"login" | "signup">("login");
  const [fullName, setFullName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const supabase = createSupabaseBrowserClient();
    if (!supabase) {
      setError(
        "Supabase credentials are not configured yet. Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local."
      );
      return;
    }

    setLoading(true);
    try {
      if (mode === "login") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (signInError) {
          setError(signInError.message);
          return;
        }
        router.push("/dashboard");
        router.refresh();
      } else {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: { full_name: fullName.trim() },
            emailRedirectTo: `${window.location.origin}/auth/callback`,
          },
        });
        if (signUpError) {
          setError(signUpError.message);
          return;
        }
        if (data.session) {
          router.push("/dashboard");
          router.refresh();
        } else {
          setNotice(
            "Staff account created! Check your inbox for email verification if confirmation is enabled in Supabase Auth."
          );
          setMode("login");
        }
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#F8FAFC] px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#065F46] text-white shadow-sm">
            <Library className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-[#0F172A]">
            SmartLib AI
          </h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Smart Library Barcode &amp; Accession Management System
          </p>
        </div>

        {!configured && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold">
              <AlertCircle className="h-4 w-4 text-[#D97706]" />
              <span>Supabase Environment Configuration Needed</span>
            </div>
            <p>
              Set <code className="rounded bg-amber-100 px-1 py-0.5">NEXT_PUBLIC_SUPABASE_URL</code>{" "}
              and{" "}
              <code className="rounded bg-amber-100 px-1 py-0.5">
                NEXT_PUBLIC_SUPABASE_ANON_KEY
              </code>{" "}
              in <code className="rounded bg-amber-100 px-1 py-0.5">.env.local</code>, and run{" "}
              <code className="rounded bg-amber-100 px-1 py-0.5">
                supabase/migrations/001_initial_schema.sql
              </code>{" "}
              in your Supabase SQL Editor.
            </p>
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle>
              {mode === "login" ? "Staff Sign In" : "Create First Library Staff Account"}
            </CardTitle>
            <CardDescription>
              {mode === "login"
                ? "Sign in with your college library credentials to access scanning and cataloguing."
                : "The first registered user automatically receives the Administrator role."}
            </CardDescription>
          </CardHeader>

          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === "signup" && (
                <div className="space-y-1.5">
                  <Label htmlFor="fullName">Full Name</Label>
                  <Input
                    id="fullName"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Dr. Kavitha Rajan"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="email">Staff Email</Label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <Input
                    id="email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="librarian@college.edu"
                    className="pl-9"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">Password</Label>
                  {mode === "login" && (
                    <Link
                      href="/forgot-password"
                      className="text-xs font-medium text-[#065F46] hover:underline"
                    >
                      Forgot password?
                    </Link>
                  )}
                </div>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <Input
                    id="password"
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="pl-9"
                  />
                </div>
              </div>

              {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-[#DC2626]">
                  {error}
                </div>
              )}

              {notice && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-[#065F46]">
                  {notice}
                </div>
              )}

              <Button type="submit" disabled={loading || !configured} className="w-full h-11">
                {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{mode === "login" ? "Sign In to SmartLib AI" : "Register Account"}</span>
              </Button>
            </form>

            <div className="mt-4 border-t border-slate-100 pt-4 text-center">
              <button
                type="button"
                onClick={() => {
                  setMode((m) => (m === "login" ? "signup" : "login"));
                  setError(null);
                  setNotice(null);
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#065F46] hover:underline cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>
                  {mode === "login"
                    ? "Initial setup? Register staff account"
                    : "Already have an account? Sign in"}
                </span>
              </button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
