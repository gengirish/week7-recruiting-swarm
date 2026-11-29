import type { ApiResponse, ErrorCode } from "@/lib/api-response";

/** Thrown by the helpers below for any non-success response. `message` is the user-facing text. */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: ErrorCode,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function unwrap<T>(res: Response): Promise<T> {
  let json: ApiResponse<T> | null = null;
  try {
    json = (await res.json()) as ApiResponse<T>;
  } catch {
    /* non-JSON body */
  }
  if (!json) throw new ApiError(`Request failed (${res.status})`, "INTERNAL", res.status);
  if (!json.success) {
    throw new ApiError(json.error || `Request failed (${res.status})`, json.code ?? "INTERNAL", res.status, json.details);
  }
  return json.data;
}

/** SWR fetcher: unwraps ApiResponse<T>, throws ApiError on success:false. */
export async function fetcher<T = unknown>(url: string): Promise<T> {
  return unwrap<T>(await fetch(url, { cache: "no-store" }));
}

/** JSON mutation helper (POST/PUT) with the same unwrap semantics. */
export async function send<T = unknown>(url: string, method: "POST" | "PUT", body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return unwrap<T>(res);
}

export async function sendForm<T = unknown>(url: string, form: FormData): Promise<T> {
  return unwrap<T>(await fetch(url, { method: "POST", body: form }));
}
