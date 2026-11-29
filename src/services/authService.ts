import { Role } from '@/types/user';
import { isAiScheduleStorageKey } from '@/lib/scheduling/generatorPersistence';

// Removes the AI schedule generator's per-user state (last generation, preview, selections) for every user on this browser.
function clearUserScopedStorage() {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && isAiScheduleStorageKey(key)) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    // Storage may be unavailable; nothing to clear.
  }
}

export type UserRole = Role;
export type UserStatus = "active" | "inactive" | "on_leave" | "resigned";

export interface AuthUser {
  id: number;
  supabase_id?: string;
  email: string;
  role: UserRole;
  full_name: string;
  statusOfAppointment?: "full-time" | "part-time" | null;
  department?: string | null;
  department_id?: number | null;
  mustChangePassword?: boolean;
}

export interface LoginResponse {
  user: AuthUser;
}

export const authService = {
  async login(email: string, password: string): Promise<LoginResponse> {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });

    const text = await res.text();

    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Unexpected server response: ${text.slice(0, 100)}`);
    }

    if (!res.ok) {
      const errorMessage =
        typeof data === "object" &&
        data !== null &&
        "error" in data &&
        typeof (data as { error?: unknown }).error === "string"
          ? (data as { error: string }).error
          : "Login failed";

      throw new Error(errorMessage);
    }

    return data as LoginResponse;
  },

  async logout(): Promise<void> {
    if (typeof window === "undefined") return;
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("Could not clear the server session.");
    } finally {
      localStorage.removeItem("user");
      clearUserScopedStorage();
    }
  },

  getCachedUser(): AuthUser | null {
    if (typeof window === "undefined") return null;
    const raw = localStorage.getItem("user");
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  },
};