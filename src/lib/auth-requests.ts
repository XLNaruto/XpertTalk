// Auth API calls: username/password login and token verification.
import { apiHeader, postData } from "@/lib/api-helper";

/** Which user type this build logs in as (EMPLOYEE or ADMIN), set via VITE_APP_USER. */
const userType = (import.meta.env.VITE_APP_USER || "employee").toUpperCase();

/** POST auth/login — returns the raw axios response (user + token in `data`), or undefined on failure. */
export async function login(username: string, password: string) {
  return postData(
    "auth/login",
    { username, password, userType, platform: "WEB" },
    apiHeader(false, 0)
  );
}

/** POST verify_token — checks a saved token and returns the user it belongs to. */
export async function getUserByToken(apiToken: string) {
  return postData(
    "verify_token",
    { api_token: apiToken },
    apiHeader(false, 0)
  );
}
