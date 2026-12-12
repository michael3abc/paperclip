import { ApiError } from "./api-error";
import { errorCopy } from "./errors";

export interface FormUploadOptions {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  stallTimeoutMs?: number;
  responseTimeoutMs?: number;
}

const UPLOAD_STALL_MS = 30_000;
const UPLOAD_RESPONSE_MS = 120_000;

export function uploadForm(
  url: string,
  body: FormData,
  headers: Headers,
  {
    signal,
    onProgress,
    stallTimeoutMs = UPLOAD_STALL_MS,
    responseTimeoutMs = UPLOAD_RESPONSE_MS,
  }: FormUploadOptions = {},
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loaded = 0;
    let percent = -1;
    let uploaded = false;
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abortUpload);
    }
    function stop(error: unknown) {
      cleanup();
      reject(error);
      xhr.abort();
    }
    function abortUpload() {
      stop(new DOMException("The operation was aborted.", "AbortError"));
    }
    function watchProgress() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stop(new ApiError(errorCopy("attachment_upload_stalled").body, 408, { error: "attachment_upload_stalled" }));
      }, stallTimeoutMs);
    }
    function reportProgress(value: number) {
      if (value <= percent) return;
      percent = value;
      onProgress?.(value);
    }

    if (signal?.aborted) {
      abortUpload();
      return;
    }
    xhr.upload.addEventListener("progress", (event) => {
      if (uploaded || event.loaded <= loaded) return;
      loaded = event.loaded;
      watchProgress();
      if (event.lengthComputable && event.total > 0) {
        reportProgress(Math.min(99, Math.floor(100 * loaded / event.total)));
      }
    });
    xhr.upload.addEventListener("load", () => {
      uploaded = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        stop(new ApiError(errorCopy("TIMEOUT").body, 408, { error: "TIMEOUT" }));
      }, responseTimeoutMs);
      reportProgress(100);
    });
    xhr.addEventListener("load", () => {
      cleanup();
      const responseHeaders = new Headers();
      for (const header of xhr.getAllResponseHeaders().trim().split(/\r?\n/)) {
        const separator = header.indexOf(":");
        if (separator > 0) responseHeaders.append(header.slice(0, separator), header.slice(separator + 1).trim());
      }
      const content = [204, 205, 304].includes(xhr.status) ? null : xhr.responseText;
      resolve(new Response(content, { status: xhr.status, headers: responseHeaders }));
    });
    xhr.addEventListener("error", () => {
      cleanup();
      reject(new TypeError("Failed to fetch"));
    });

    xhr.open("POST", url);
    xhr.withCredentials = true;
    headers.forEach((value, name) => xhr.setRequestHeader(name, value));
    signal?.addEventListener("abort", abortUpload, { once: true });
    try {
      xhr.send(body);
      watchProgress();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
