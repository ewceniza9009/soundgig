//! Control-plane HTTPS proxy for Gemini and NVIDIA NIM chat completions.
//! Zero audio/MIDI real-time path involvement and zero extra crate dependencies.

use serde_json::{json, Value};

const MAX_API_KEY_LEN: usize = 256;
const MAX_MODEL_LEN: usize = 120;
const MAX_PROMPT_LEN: usize = 32 * 1024;
#[cfg(target_os = "windows")]
const MAX_RESPONSE_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone)]
pub struct AiChatRequest {
    pub provider: String,
    pub api_key: String,
    pub model: String,
    pub prompt: String,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f32>,
}

#[derive(Debug, PartialEq)]
struct ValidatedAiChatRequest {
    provider: String,
    api_key: String,
    model: String,
    prompt: String,
    max_tokens: u32,
    temperature: f32,
}

fn validate_request(req: &AiChatRequest) -> Result<ValidatedAiChatRequest, &'static str> {
    let provider = req.provider.trim().to_ascii_lowercase();
    if provider != "nvidia" && provider != "gemini" {
        return Err("unsupported_ai_provider");
    }
    let raw_key = req
        .api_key
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim();
    let api_key = if raw_key.len() >= 7 && raw_key[..7].eq_ignore_ascii_case("bearer ") {
        raw_key[7..].trim()
    } else {
        raw_key
    };
    if api_key.is_empty() || api_key.len() > MAX_API_KEY_LEN || api_key.contains(['\r', '\n', '\0'])
    {
        return Err("invalid_ai_api_key");
    }
    let model = req.model.trim();
    let valid_model = (2..=MAX_MODEL_LEN).contains(&model.len())
        && !model.contains("..")
        && !(provider == "gemini" && model.contains('/'))
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-'));
    if !valid_model {
        return Err("invalid_ai_model");
    }
    let prompt = req.prompt.trim();
    if prompt.is_empty() || prompt.len() > MAX_PROMPT_LEN {
        return Err("invalid_ai_prompt");
    }
    let max_tokens = req.max_tokens.unwrap_or(1600).clamp(64, 8192);
    let temperature = req
        .temperature
        .filter(|v| v.is_finite())
        .unwrap_or(0.15)
        .clamp(0.0, 1.0);
    Ok(ValidatedAiChatRequest {
        provider,
        api_key: api_key.to_owned(),
        model: model.to_owned(),
        prompt: prompt.to_owned(),
        max_tokens,
        temperature,
    })
}

pub fn run_ai_chat_completion(req: AiChatRequest) -> Value {
    let validated = match validate_request(&req) {
        Ok(v) => v,
        Err(err) => return json!({ "ok": false, "error": err }),
    };

    let (host, path, auth_header, payload) = if validated.provider == "gemini" {
        (
            "generativelanguage.googleapis.com",
            format!("/v1beta/models/{}:generateContent", validated.model),
            format!("x-goog-api-key: {}\r\n", validated.api_key),
            json!({
                "contents": [{ "role": "user", "parts": [{ "text": validated.prompt }] }],
                "generationConfig": {
                    "temperature": validated.temperature,
                    "maxOutputTokens": validated.max_tokens,
                },
            }),
        )
    } else {
        (
            "integrate.api.nvidia.com",
            "/v1/chat/completions".to_owned(),
            format!("Authorization: Bearer {}\r\n", validated.api_key),
            json!({
                "model": validated.model,
                "messages": [{ "role": "user", "content": validated.prompt }],
                "temperature": validated.temperature,
                "max_tokens": validated.max_tokens,
                "stream": false,
            }),
        )
    };
    let body_bytes = match serde_json::to_vec(&payload) {
        Ok(b) => b,
        Err(_) => return json!({ "ok": false, "error": "serialize_failed" }),
    };

    post_https_json(host, &path, &auth_header, &body_bytes)
}

#[cfg(not(target_os = "windows"))]
fn post_https_json(_host: &str, _path: &str, _auth_header: &str, _body_bytes: &[u8]) -> Value {
    json!({ "ok": false, "error": "native_ai_proxy_windows_only" })
}

#[cfg(target_os = "windows")]
fn post_https_json(host: &str, path: &str, auth_header: &str, body_bytes: &[u8]) -> Value {
    use std::ffi::c_void;
    use std::ptr;

    type HInternet = *mut c_void;
    type Dword = u32;
    type Bool = i32;

    const WINHTTP_ACCESS_TYPE_DEFAULT_PROXY: Dword = 0;
    const WINHTTP_FLAG_SECURE: Dword = 0x0080_0000;
    const WINHTTP_ADDREQ_FLAG_ADD: Dword = 0x2000_0000;
    const WINHTTP_QUERY_STATUS_CODE: Dword = 19;
    const WINHTTP_QUERY_FLAG_NUMBER: Dword = 0x2000_0000;

    #[link(name = "winhttp")]
    extern "system" {
        fn WinHttpOpen(
            psz_agent_w: *const u16,
            dw_access_type: Dword,
            psz_proxy_w: *const u16,
            psz_proxy_bypass_w: *const u16,
            dw_flags: Dword,
        ) -> HInternet;
        fn WinHttpSetTimeouts(
            h_internet: HInternet,
            n_resolve_timeout: i32,
            n_connect_timeout: i32,
            n_send_timeout: i32,
            n_receive_timeout: i32,
        ) -> Bool;
        fn WinHttpConnect(
            h_session: HInternet,
            pswz_server_name: *const u16,
            n_server_port: u16,
            dw_reserved: Dword,
        ) -> HInternet;
        fn WinHttpOpenRequest(
            h_connect: HInternet,
            pwsz_verb: *const u16,
            pwsz_object_name: *const u16,
            pwsz_version: *const u16,
            pwsz_referrer: *const u16,
            ppwsz_accept_types: *const *const u16,
            dw_flags: Dword,
        ) -> HInternet;
        fn WinHttpAddRequestHeaders(
            h_request: HInternet,
            lpsz_headers: *const u16,
            dw_headers_length: Dword,
            dw_modifiers: Dword,
        ) -> Bool;
        fn WinHttpSendRequest(
            h_request: HInternet,
            lpsz_headers: *const u16,
            dw_headers_length: Dword,
            lp_optional: *const c_void,
            dw_optional_length: Dword,
            dw_total_length: Dword,
            dw_context: usize,
        ) -> Bool;
        fn WinHttpReceiveResponse(h_request: HInternet, lp_reserved: *mut c_void) -> Bool;
        fn WinHttpQueryHeaders(
            h_request: HInternet,
            dw_info_level: Dword,
            pwsz_name: *const u16,
            lp_buffer: *mut c_void,
            lpdw_buffer_length: *mut Dword,
            lpdw_index: *mut Dword,
        ) -> Bool;
        fn WinHttpQueryDataAvailable(
            h_request: HInternet,
            lpdw_number_of_bytes_available: *mut Dword,
        ) -> Bool;
        fn WinHttpReadData(
            h_request: HInternet,
            lp_buffer: *mut c_void,
            dw_number_of_bytes_to_read: Dword,
            lpdw_number_of_bytes_read: *mut Dword,
        ) -> Bool;
        fn WinHttpCloseHandle(h_internet: HInternet) -> Bool;
    }

    struct WinHttpHandle(HInternet);
    impl Drop for WinHttpHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = WinHttpCloseHandle(self.0);
                }
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let agent = to_wide("SoundGig-Studio/2.9.7");
    let host_w = to_wide(host);
    let verb = to_wide("POST");
    let path_w = to_wide(path);
    let headers = to_wide(&format!(
        "Content-Type: application/json\r\nAccept: application/json\r\n{auth_header}"
    ));

    unsafe {
        let session = WinHttpHandle(WinHttpOpen(
            agent.as_ptr(),
            WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
            ptr::null(),
            ptr::null(),
            0,
        ));
        if session.0.is_null() {
            return json!({ "ok": false, "error": "winhttp_open_failed" });
        }
        let _ = WinHttpSetTimeouts(session.0, 12_000, 12_000, 15_000, 35_000);

        let connect = WinHttpHandle(WinHttpConnect(session.0, host_w.as_ptr(), 443, 0));
        if connect.0.is_null() {
            return json!({ "ok": false, "error": "winhttp_connect_failed" });
        }

        let request = WinHttpHandle(WinHttpOpenRequest(
            connect.0,
            verb.as_ptr(),
            path_w.as_ptr(),
            ptr::null(),
            ptr::null(),
            ptr::null(),
            WINHTTP_FLAG_SECURE,
        ));
        if request.0.is_null() {
            return json!({ "ok": false, "error": "winhttp_request_failed" });
        }

        if WinHttpAddRequestHeaders(
            request.0,
            headers.as_ptr(),
            headers.len().saturating_sub(1) as Dword,
            WINHTTP_ADDREQ_FLAG_ADD,
        ) == 0
        {
            return json!({ "ok": false, "error": "winhttp_headers_failed" });
        }

        let body_len = match u32::try_from(body_bytes.len()) {
            Ok(n) => n,
            Err(_) => return json!({ "ok": false, "error": "payload_too_large" }),
        };

        if WinHttpSendRequest(
            request.0,
            ptr::null(),
            0,
            body_bytes.as_ptr() as *const c_void,
            body_len,
            body_len,
            0,
        ) == 0
        {
            return json!({ "ok": false, "error": "winhttp_send_failed" });
        }

        if WinHttpReceiveResponse(request.0, ptr::null_mut()) == 0 {
            return json!({ "ok": false, "error": "winhttp_receive_failed" });
        }

        let mut status: Dword = 0;
        let mut status_len = std::mem::size_of::<Dword>() as Dword;
        if WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            ptr::null(),
            (&mut status as *mut Dword).cast::<c_void>(),
            &mut status_len,
            ptr::null_mut(),
        ) == 0
        {
            return json!({ "ok": false, "error": "winhttp_status_failed" });
        }

        let mut out = Vec::with_capacity(4096);
        loop {
            let mut avail: Dword = 0;
            if WinHttpQueryDataAvailable(request.0, &mut avail) == 0 {
                return json!({ "ok": false, "error": "winhttp_query_failed" });
            }
            if avail == 0 {
                break;
            }
            let remaining = MAX_RESPONSE_BYTES.saturating_sub(out.len());
            if remaining == 0 {
                break;
            }
            let to_read = (avail as usize).min(remaining).min(8192);
            let mut chunk = vec![0u8; to_read];
            let mut read_bytes: Dword = 0;
            if WinHttpReadData(
                request.0,
                chunk.as_mut_ptr().cast::<c_void>(),
                to_read as Dword,
                &mut read_bytes,
            ) == 0
            {
                return json!({ "ok": false, "error": "winhttp_read_failed" });
            }
            if read_bytes == 0 {
                break;
            }
            out.extend_from_slice(&chunk[..read_bytes as usize]);
        }

        let body = String::from_utf8_lossy(&out).into_owned();
        json!({ "ok": true, "status": status, "body": body })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_req() -> AiChatRequest {
        AiChatRequest {
            provider: "nvidia".into(),
            api_key: "nvapi-test-key".into(),
            model: "nvidia/nemotron-3.5-lightning-30b-a3b".into(),
            prompt: "Generate chords for Versace on the Floor".into(),
            max_tokens: Some(1600),
            temperature: Some(0.15),
        }
    }

    #[test]
    fn validate_request_accepts_valid_nvidia_and_gemini_requests() {
        let out = validate_request(&valid_req()).expect("valid nvidia request");
        assert_eq!(out.provider, "nvidia");
        assert_eq!(out.api_key, "nvapi-test-key");
        assert_eq!(out.model, "nvidia/nemotron-3.5-lightning-30b-a3b");
        assert_eq!(out.max_tokens, 1600);

        let mut g = valid_req();
        g.provider = "gemini".into();
        g.api_key = " \"AIzaTest\" ".into();
        g.model = "gemini-flash-lite-latest".into();
        let out_g = validate_request(&g).expect("valid gemini request");
        assert_eq!(out_g.provider, "gemini");
        assert_eq!(out_g.api_key, "AIzaTest");
        assert_eq!(out_g.model, "gemini-flash-lite-latest");

        g.model = "gemini/bad".into();
        assert_eq!(validate_request(&g), Err("invalid_ai_model"));
    }

    #[test]
    fn validate_request_rejects_bad_provider_crlf_model_and_prompt() {
        let mut r = valid_req();
        r.provider = "evil".into();
        assert_eq!(validate_request(&r), Err("unsupported_ai_provider"));

        let mut r = valid_req();
        r.api_key = "nvapi-bad\r\nX-Injected: 1".into();
        assert_eq!(validate_request(&r), Err("invalid_ai_api_key"));

        let mut r = valid_req();
        r.model = "../evil model".into();
        assert_eq!(validate_request(&r), Err("invalid_ai_model"));

        let mut r = valid_req();
        r.prompt = "x".repeat(MAX_PROMPT_LEN + 1);
        assert_eq!(validate_request(&r), Err("invalid_ai_prompt"));
    }

    #[test]
    fn validate_request_clamps_max_tokens_and_temperature() {
        let mut r = valid_req();
        r.max_tokens = Some(999_999);
        r.temperature = Some(f32::NAN);
        let out = validate_request(&r).expect("clamped");
        assert_eq!(out.max_tokens, 8192);
        assert!((out.temperature - 0.15).abs() < f32::EPSILON);

        let mut r = valid_req();
        r.max_tokens = Some(1);
        r.temperature = Some(9.0);
        let out = validate_request(&r).expect("clamped");
        assert_eq!(out.max_tokens, 64);
        assert!((out.temperature - 1.0).abs() < f32::EPSILON);
    }
}
