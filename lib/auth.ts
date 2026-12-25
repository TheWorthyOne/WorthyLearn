import { NextResponse } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { getSupabaseUserClient } from "@/lib/supabase";

export type AuthResult =
  | {
      ok: true;
      user: User;
      accessToken: string;
      supabase: SupabaseClient;
    }
  | {
      ok: false;
      response: NextResponse;
    };

function parseCookies(cookieHeader: string): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      cookies.set(name, decodeURIComponent(rawValue));
    } catch {
      cookies.set(name, rawValue);
    }
  }
  return cookies;
}

function extractTokenFromAuthCookieValue(rawValue: string): string | null {
  if (!rawValue) return null;

  let decoded = rawValue;
  if (decoded.startsWith("base64-")) {
    try {
      decoded = Buffer.from(decoded.slice("base64-".length), "base64").toString("utf8");
    } catch {
      return null;
    }
  }

  try {
    const parsed: unknown = JSON.parse(decoded);
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].trim()) {
      return parsed[0].trim();
    }
    if (
      parsed
      && typeof parsed === "object"
      && "access_token" in parsed
      && typeof (parsed as { access_token?: unknown }).access_token === "string"
    ) {
      const token = (parsed as { access_token: string }).access_token.trim();
      return token || null;
    }
  } catch {
    // Not JSON; fall through
  }

  return null;
}

export function extractAccessToken(req: Request): string | null {
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) {
      const token = match[1].trim();
      if (token.length > 0) return token;
    }
  }

  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;

  const cookies = parseCookies(cookieHeader);

  const directToken = cookies.get("sb-access-token")?.trim();
  if (directToken) return directToken;

  // Support standard Supabase SSR / browser auth cookies:
  // sb-<project-ref>-auth-token or chunked sb-<project-ref>-auth-token.0, .1, ...
  const baseCookieNames = new Set<string>();
  for (const name of cookies.keys()) {
    if (/^sb-[^-]+-auth-token(?:\.\d+)?$/.test(name)) {
      baseCookieNames.add(name.replace(/\.\d+$/, ""));
    }
  }

  for (const baseName of baseCookieNames) {
    const unchunked = cookies.get(baseName);
    if (unchunked) {
      const token = extractTokenFromAuthCookieValue(unchunked);
      if (token) return token;
    }

    const chunks: string[] = [];
    for (let i = 0; ; i++) {
      const chunk = cookies.get(`${baseName}.${i}`);
      if (chunk === undefined) break;
      chunks.push(chunk);
    }
    if (chunks.length > 0) {
      const token = extractTokenFromAuthCookieValue(chunks.join(""));
      if (token) return token;
    }
  }

  return null;
}

export async function requireAuthenticatedUser(req: Request): Promise<AuthResult> {
  const accessToken = extractAccessToken(req);
  if (!accessToken) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Authentication required." }, { status: 401 }),
    };
  }

  const supabase = getSupabaseUserClient(accessToken);
  if (!supabase) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Authentication required." }, { status: 401 }),
    };
  }

  try {
    const { data, error } = await supabase.auth.getUser(accessToken);
    if (error || !data?.user?.id) {
      return {
        ok: false,
        response: NextResponse.json({ error: "Invalid or expired session." }, { status: 401 }),
      };
    }

    return {
      ok: true,
      user: data.user,
      accessToken,
      supabase,
    };
  } catch (err) {
    console.error("Supabase auth verification failed", err);
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid or expired session." }, { status: 401 }),
    };
  }
}
