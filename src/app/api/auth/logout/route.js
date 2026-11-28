import { NextResponse } from "next/server";
import {
  CLEARANCE_SESSION_COOKIE,
  clearClearanceSessionCookieOptions,
} from "@/lib/auth/clearanceReviewSession";

export async function POST() {
  const response = NextResponse.json({ message: "Logged out" });
  response.cookies.set(
    CLEARANCE_SESSION_COOKIE,
    "",
    clearClearanceSessionCookieOptions()
  );
  return response;
}
