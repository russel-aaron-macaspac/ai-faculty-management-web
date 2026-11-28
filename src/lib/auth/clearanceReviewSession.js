import { createHmac, timingSafeEqual } from "node:crypto";
import { getClearanceOfficeIdForRole, normalizeApprovalOfficerRole } from "@/lib/roleConfig";

export const CLEARANCE_SESSION_COOKIE = "faculty_management_session";
const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

function getSigningKey() {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY");
  return createHmac("sha256", serviceRoleKey)
    .update("faculty-management-session-v1")
    .digest();
}

function sign(payload) {
  return createHmac("sha256", getSigningKey()).update(payload).digest("base64url");
}

function getSessionToken(request) {
  const cookieHeader = request.headers.get("cookie") || "";
  const cookie = cookieHeader.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${CLEARANCE_SESSION_COOKIE}=`));
  if (!cookie) return null;
  try {
    return decodeURIComponent(cookie.slice(CLEARANCE_SESSION_COOKIE.length + 1));
  } catch {
    return null;
  }
}

export function createClearanceSessionToken(userId) {
  const payload = Buffer.from(JSON.stringify({
    userId: String(userId),
    expiresAt: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS,
  })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function clearanceSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

export function clearClearanceSessionCookieOptions() {
  return {
    ...clearanceSessionCookieOptions(),
    maxAge: 0,
    expires: new Date(0),
  };
}

function verifyClearanceSessionToken(token) {
  if (!token) return null;
  const separator = token.indexOf(".");
  if (separator <= 0 || separator === token.length - 1) return null;

  const payload = token.slice(0, separator);
  const suppliedSignature = Buffer.from(token.slice(separator + 1), "base64url");
  const expectedSignature = Buffer.from(sign(payload), "base64url");
  if (
    suppliedSignature.length !== expectedSignature.length
    || !timingSafeEqual(suppliedSignature, expectedSignature)
  ) {
    return null;
  }

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (
      typeof claims.userId !== "string"
      || !/^\d+$/.test(claims.userId)
      || !Number.isFinite(claims.expiresAt)
      || claims.expiresAt <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export async function getAuthenticatedClearanceAccount(request, supabase) {
  const claims = verifyClearanceSessionToken(getSessionToken(request));
  if (!claims) return { error: "Authentication required", status: 401 };

  const { data: user, error: userError } = await supabase
    .from("users")
    .select("user_id, supabase_id, email, role, status, approval_status, first_name, middle_name, last_name")
    .eq("user_id", Number(claims.userId))
    .maybeSingle();

  if (userError) {
    console.error("[CLEARANCE REVIEW AUTH USER ERROR]", userError);
    return { error: "Could not verify reviewer account", status: 500 };
  }
  if (!user || user.status !== "active" || user.approval_status === "pending") {
    return { error: "Active account required", status: 403 };
  }
  return {
    user,
    role: normalizeApprovalOfficerRole(user.role, user.email),
  };
}

export async function authorizeClearanceReviewer(request, supabase, clearanceId) {
  const account = await getAuthenticatedClearanceAccount(request, supabase);
  if (account.error) return account;
  const { user, role } = account;
  if (!user.supabase_id) {
    return { error: "Reviewer account is missing its UUID", status: 403 };
  }

  const requiredOfficeId = role === "admin"
    ? 6
    : getClearanceOfficeIdForRole(role);
  if (requiredOfficeId === undefined) {
    return { error: "Checker role required", status: 403 };
  }

  const { data: clearance, error: clearanceError } = await supabase
    .from("clearances")
    .select("document_id, office_id")
    .eq("document_id", clearanceId)
    .maybeSingle();

  if (clearanceError) {
    console.error("[CLEARANCE REVIEW AUTH CLEARANCE ERROR]", clearanceError);
    return { error: "Could not verify clearance office", status: 500 };
  }
  if (!clearance) return { error: "Clearance not found", status: 404 };
  if (String(clearance.office_id) !== String(requiredOfficeId)) {
    return { error: "This checker cannot review clearances for another office", status: 403 };
  }

  return {
    user,
    role,
    fullName: [user.first_name, user.middle_name, user.last_name].filter(Boolean).join(" "),
  };
}
