import { isUser, type User, type LoginCredentials, type RegistrationCredentials } from "../auth/types";
import { apiRequest, type RequestOptions } from "./client";
import { ApiError } from "./errors";

type AuthOptions = Pick<RequestOptions, "signal" | "timeoutMs">;

async function userRequest(path: string, options: RequestOptions, status: number): Promise<User> {
  const response = await apiRequest(path, options);
  if (response.status !== status || !isUser(response.data)) throw new ApiError("invalid-response", "Invalid user response", response.status);
  return response.data;
}

/** Creates an account only; does not establish a session. */
export function register(credentials: RegistrationCredentials, options: AuthOptions = {}): Promise<User> {
  return userRequest("/api/auth/register", { ...options, method: "POST", json: { email: credentials.email, password: credentials.password } }, 201);
}

export function login(credentials: LoginCredentials, options: AuthOptions = {}): Promise<User> {
  return userRequest("/api/auth/login", { ...options, method: "POST", json: { email: credentials.email, password: credentials.password } }, 200);
}

export function getCurrentUser(options: AuthOptions = {}): Promise<User> {
  return userRequest("/api/auth/me", { ...options, method: "GET" }, 200);
}

export async function logout(options: AuthOptions = {}): Promise<void> {
  const response = await apiRequest("/api/auth/logout", { ...options, method: "POST" });
  if (response.status !== 204) throw new ApiError("invalid-response", "Invalid logout response", response.status);
}
