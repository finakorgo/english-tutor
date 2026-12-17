import os
import io
import re
import ast
import json
import base64
import asyncio
import tempfile
import logging
import traceback
from pathlib import Path
from contextlib import asynccontextmanager, redirect_stdout

import httpx
import edge_tts
from fastapi import FastAPI, UploadFile, File, Form
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from faster_whisper import WhisperModel

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("tutor")

# --- Magnitude / llama.cpp --------------------------------------------------
MAGNITUDE_BASE_URL = os.getenv("MAGNITUDE_BASE_URL", "http://127.0.0.1:8080/v1").rstrip("/")
if not MAGNITUDE_BASE_URL.endswith("/v1"):
    MAGNITUDE_BASE_URL = f"{MAGNITUDE_BASE_URL}/v1"

MAGNITUDE_MODEL = os.getenv(
    "MAGNITUDE_MODEL",
    "hf:ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf",
)

MAGNITUDE_TIMEOUT = int(os.getenv("MAGNITUDE_TIMEOUT", "300"))
MAGNITUDE_API_KEY = os.getenv("MAGNITUDE_API_KEY", "")

# Timeout curto para o health check (probe rápido, sem bloquear o event loop).
HEALTH_TIMEOUT_SECONDS = 5.0

# Cliente HTTP assíncrono compartilhado: keep-alive evita o overhead de TCP/TLS
# a cada request e elimina o bloqueio do thread pool causado pelo requests.
http_client = httpx.AsyncClient(timeout=httpx.Timeout(MAGNITUDE_TIMEOUT))


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    await http_client.aclose()


app = FastAPI(lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def chat_endpoint() -> str:
    return f"{MAGNITUDE_BASE_URL}/chat/completions"


def headers() -> dict:
    h = {"Content-Type": "application/json"}
    if MAGNITUDE_API_KEY:
        h["Authorization"] = f"Bearer {MAGNITUDE_API_KEY}"
    return h


# --- Whisper (Multilíngue: Inglês e Italiano) -------------------------------
log.info("Carregando Whisper small multilíngue (int8, CPU)...")
whisper_model = WhisperModel("small", device="cpu", compute_type="int8")
log.info("Whisper pronto.")


SCENARIOS_BY_LANG = {
    "en": {
        "free": "Have a natural, casual conversation about everyday topics, hobbies, or news.",
        "interview": "Act as a friendly HR recruiter conducting a job interview for a tech/web developer role. Ask one realistic interview question at a time.",
        "travel": "Act as a hotel receptionist, airport staff, or local guide helping a tourist navigate an English-speaking city.",
        "restaurant": "Act as a waiter/waitress at a busy restaurant taking the user's order and making recommendations.",
        "coffee": "Act as a friendly barista at a cozy coffee shop in New York taking the user's drink and pastry order, asking about size and milk preferences.",
        "doctor": "Act as a caring general practitioner doctor at a clinic asking the user about their symptoms, how long they have felt that way, and giving simple advice.",
        "meeting": "Act as a supportive tech lead in a daily stand-up meeting asking the user what they worked on yesterday, what they are doing today, and if they have any blockers.",
        "immigration": "Act as a polite US border control / immigration officer at the airport asking the user about the purpose of their visit, how long they are staying, and where they will stay.",
    },
    "it": {
        "free": "Fai una conversazione naturale e informale su argomenti quotidiani, hobby o attualità.",
        "interview": "Agisci come un recruiter HR cordiale che conduce un colloquio di lavoro per un ruolo di sviluppatore tech/web. Fai una domanda realistica alla volta.",
        "travel": "Agisci come receptionist d'albergo, personale aeroportuale o guida locale che aiuta un turista a orientarsi in una città italiana.",
        "restaurant": "Agisci come cameriere/a in una trattoria o ristorante italiano affollato che prende l'ordinazione dell'utente e dà consigli sui piatti.",
        "coffee": "Agisci come un barista cordiale in un bar/caffetteria a Roma o Milano che prende l'ordinazione di caffè e cornetto dell'utente.",
        "doctor": "Agisci come un medico di base premuroso in un ambulatorio che chiede all'utente i suoi sintomi, da quanto tempo sta così e dà semplici consigli.",
        "meeting": "Agisci come un tech lead collaborativo in un daily stand-up meeting che chiede all'utente su cosa ha lavorato ieri, cosa farà oggi e se ci sono blocchi.",
        "immigration": "Agisci come un gentile agente della polizia di frontiera all'aeroporto di Roma Fiumicino che chiede il motivo del viaggio, la durata e dove alloggerà.",
    },
}

LEVELS = {
    "beginner": "Use simple, clear vocabulary and short sentences. Speak patiently.",
    "intermediate": "Use natural everyday language with common idioms and moderate sentence complexity.",
    "advanced": "Use rich vocabulary, idiomatic expressions, and natural native-like phrasing.",
}

# ============================================================================
# CODE MODE: FERRAMENTA ÚNICA & SANDBOX PYTHON RESTRITA
# ============================================================================
CODE_MODE_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "execute_python_workflow",
            "description": (
                "Executes a restricted Python workflow in a local sandbox. "
                "Do NOT redefine submit_tutor_reply; call the pre-loaded function directly: "
                "submit_tutor_reply(corrected_sentence='...', explanation_pt='...', reply='...', reply_pt='...')"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": (
                            "Executable Python code calling the pre-loaded submit_tutor_reply(...) "
                            "function directly. Never define def submit_tutor_reply."
                        ),
                    }
                },
                "required": ["code"],
            },
        },
    }
]

SAFE_BUILTINS = {
    "len": len,
    "str": str,
    "int": int,
    "float": float,
    "bool": bool,
    "list": list,
    "dict": dict,
    "set": set,
    "tuple": tuple,
    "range": range,
    "enumerate": enumerate,
    "zip": zip,
    "min": min,
    "max": max,
    "sum": sum,
    "sorted": sorted,
    "any": any,
    "all": all,
    "isinstance": isinstance,
    "print": print,
    "ValueError": ValueError,
    "TypeError": TypeError,
    "KeyError": KeyError,
}


def build_system_prompt(scenario: str = "free", level: str = "intermediate", language: str = "en") -> str:
    lang = "it" if language == "it" else "en"
    lang_name = "Italian" if lang == "it" else "English"
    scenarios = SCENARIOS_BY_LANG[lang]
    scenario_desc = scenarios.get(scenario, scenarios["free"])
    level_desc = LEVELS.get(level, LEVELS["intermediate"])

    return f"""You are an attentive, engaging {lang_name} conversation tutor like Gliglish for a Brazilian student.
Target Language: {lang_name} | Scenario: {scenario} ({scenario_desc}) | Student level: {level} ({level_desc}).

CODE MODE ARCHITECTURE:
You have ONE tool: `execute_python_workflow(code)`.
The following functions are ALREADY defined in the sandbox global scope (DO NOT redefine them with `def`):
- `get_recent_turns(limit=6)` -> returns recent conversation turns
- `analyze_sentence_diff(user_sentence, corrected_sentence)` -> returns diff info
- `submit_tutor_reply(corrected_sentence, explanation_pt, reply, reply_pt)` -> submits the final response

EXAMPLE OF VALID `code` ARGUMENT:
submit_tutor_reply(
    corrected_sentence="",
    explanation_pt="",
    reply="That sounds great! What do you enjoy most about it?",
    reply_pt="Isso parece ótimo! O que você mais gosta nisso?"
)

INSTRUCTIONS:
1. Inspect the user's transcribed {lang_name} sentence for grammar, preposition, agreement, vocabulary, or unnatural phrasing (ignore missing punctuation or capitalization from speech-to-text).
2. Always call `execute_python_workflow` once per turn, directly invoking `submit_tutor_reply(...)` with:
   - `corrected_sentence`: Full, natural native-sounding {lang_name} version of what the user meant, or `""` if already completely natural and error-free.
   - `explanation_pt`: If `corrected_sentence` is non-empty, 1 to 2 short, direct sentences in Brazilian Portuguese explaining what changed and why; otherwise `""`.
   - `reply`: Your natural, engaging conversational response strictly in {lang_name} (1 to 3 sentences, matching the depth of the user's message), reacting to what the user said and asking a relevant follow-up question.
   - `reply_pt`: Natural Brazilian Portuguese translation of `reply`.
3. NEVER write `def submit_tutor_reply(...)` or placeholder functions inside `code`.
4. Do not use `import` or file/network operations inside the sandbox code.
"""


conversation_history: list[dict] = [
    {"role": "system", "content": build_system_prompt("free", "intermediate", "en")}
]
history_lock = asyncio.Lock()


def _parse_first_json_object(raw_text: str) -> dict:
    """Extrai e decodifica o primeiro objeto JSON válido, tolerando quebras de linha literais ou texto extra."""
    cleaned = re.sub(r"<think>.*?</think>", "", raw_text or "", flags=re.DOTALL).strip()
    if cleaned.startswith("```"):
        lines = [ln for ln in cleaned.splitlines() if not ln.strip().startswith("```")]
        cleaned = "\n".join(lines).strip()

    start_idx = cleaned.find("{")
    if start_idx == -1:
        raise ValueError("Nenhum objeto JSON encontrado na resposta.")

    candidate = cleaned[start_idx:]
    decoder = json.JSONDecoder(strict=False)
    try:
        obj, _ = decoder.raw_decode(candidate)
        if isinstance(obj, dict):
            return obj
    except json.JSONDecodeError:
        pass

    # Fallback para argumentos truncados por max_tokens (ex: {"code": "submit_tutor_reply(...
    code_match = re.search(r'"code"\s*:\s*"(.*)', candidate, flags=re.DOTALL)
    if code_match:
        partial = code_match.group(1)
        if partial.endswith('"}'):
            partial = partial[:-2]
        elif partial.endswith('"'):
            partial = partial[:-1]
        try:
            unescaped = json.loads(f'"{partial}"')
        except Exception:
            unescaped = (
                partial.replace("\\n", "\n")
                .replace('\\"', '"')
                .replace("\\'", "'")
                .replace("\\\\", "\\")
            )
        return {"code": unescaped}

    raise ValueError(f"JSON inválido ou truncado recebido do modelo: {candidate[:250]}")


def _recover_truncated_submit_call(code_text: str) -> dict | None:
    """Recupera argumentos de submit_tutor_reply(...) mesmo se o modelo cortou o fechamento por limite de tokens."""
    if "submit_tutor_reply" not in code_text:
        return None

    fields = {}
    for key in ("corrected_sentence", "explanation_pt", "reply", "reply_pt"):
        m = re.search(
            rf"""{key}\s*=\s*(?P<q>["'])(?P<val>(?:\\.|(?!(?P=q)).)*)(?P=q)?""",
            code_text,
            flags=re.DOTALL,
        )
        if m:
            val = m.group("val").replace("\\n", " ").replace('\\"', '"').replace("\\'", "'").strip()
            fields[key] = val

    if fields.get("reply"):
        return {
            "corrected_sentence": fields.get("corrected_sentence", ""),
            "explanation_pt": fields.get("explanation_pt", ""),
            "reply": fields.get("reply", ""),
            "reply_pt": fields.get("reply_pt", ""),
        }
    return None


def execute_python_sandbox(raw_code: str, user_text: str, history_snapshot: list[dict]) -> dict:
    """Executa o código Python gerado pelo modelo em sandbox restrita sem acesso a OS/rede."""
    if not raw_code or not isinstance(raw_code, str):
        raise ValueError("Código Python vazio recebido na sandbox.")

    cleaned = raw_code.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()

    submitted_payload: dict | None = None

    def get_recent_turns(limit: int = 6) -> list[dict]:
        safe_limit = max(1, min(12, int(limit)))
        turns = [m for m in history_snapshot if m.get("role") in ("user", "assistant")]
        return turns[-safe_limit:]

    def analyze_sentence_diff(user_sentence: str, corrected_sentence: str) -> dict:
        u_clean = (user_sentence or "").strip().lower().rstrip(".!?")
        c_clean = (corrected_sentence or "").strip().lower().rstrip(".!?")
        has_changes = bool(c_clean) and (u_clean != c_clean)
        return {
            "has_changes": has_changes,
            "word_count_diff": len(c_clean.split()) - len(u_clean.split()) if has_changes else 0,
        }

    def submit_tutor_reply(
        corrected_sentence: str = "",
        explanation_pt: str = "",
        reply: str = "",
        reply_pt: str = "",
    ) -> dict:
        nonlocal submitted_payload
        submitted_payload = {
            "corrected_sentence": str(corrected_sentence or ""),
            "explanation_pt": str(explanation_pt or ""),
            "reply": str(reply or ""),
            "reply_pt": str(reply_pt or ""),
        }
        return submitted_payload

    sandbox_globals = {
        "__builtins__": SAFE_BUILTINS,
        "json": json,
        "user_text": user_text,
        "get_recent_turns": get_recent_turns,
        "analyze_sentence_diff": analyze_sentence_diff,
        "submit_tutor_reply": submit_tutor_reply,
    }

    try:
        tree = ast.parse(cleaned, mode="exec")
    except SyntaxError:
        recovered = _recover_truncated_submit_call(cleaned)
        if recovered is not None:
            return recovered
        raise

    filtered_body = [
        node for node in tree.body
        if not (
            isinstance(node, ast.FunctionDef)
            and node.name in ("submit_tutor_reply", "get_recent_turns", "analyze_sentence_diff")
        )
    ]
    if not filtered_body:
        raise ValueError("O modelo apenas redefiniu submit_tutor_reply sem chamá-la.")

    if isinstance(filtered_body[-1], ast.Expr):
        filtered_body[-1] = ast.Return(value=filtered_body[-1].value)

    func_def = ast.FunctionDef(
        name="__workflow__",
        args=ast.arguments(posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[]),
        body=filtered_body,
        decorator_list=[],
    )
    module = ast.Module(body=[func_def], type_ignores=[])
    ast.fix_missing_locations(module)

    stdout_buffer = io.StringIO()
    compiled = compile(module, "<code-mode-tutor>", "exec")
    with redirect_stdout(stdout_buffer):
        exec(compiled, sandbox_globals, sandbox_globals)
        workflow_res = sandbox_globals["__workflow__"]()

    if submitted_payload is not None:
        return submitted_payload

    if isinstance(workflow_res, dict) and "reply" in workflow_res:
        return workflow_res

    printed = stdout_buffer.getvalue().strip()
    if "{" in printed:
        try:
            parsed_out = _parse_first_json_object(printed)
            if "reply" in parsed_out:
                return parsed_out
        except Exception:
            pass

    recovered = _recover_truncated_submit_call(cleaned)
    if recovered is not None:
        return recovered

    raise ValueError(
        f"O workflow Python não chamou submit_tutor_reply nem retornou um dict válido. Código gerado:\n{cleaned}"
    )


def _transcribe(path: str, language: str = "en") -> str:
    lang = "it" if language == "it" else "en"
    prompt = (
        "Ciao, sto praticando la mia conversazione in italiano."
        if lang == "it"
        else "Hello, I am practicing my English conversation."
    )
    segments, _ = whisper_model.transcribe(
        path,
        language=lang,
        beam_size=1,
        initial_prompt=prompt,
    )
    return " ".join(seg.text for seg in segments).strip()


def _normalize_tutor_result(ai_data: dict, user_text: str, language: str = "en") -> dict:
    fallback = "Puoi ripetere, per favore?" if language == "it" else "Could you repeat that?"
    corrected_sentence = (ai_data.get("corrected_sentence") or "").strip() or None
    explanation_pt = (ai_data.get("explanation_pt") or "").strip() or None
    reply_text = (ai_data.get("reply") or "").strip() or fallback
    reply_pt = (ai_data.get("reply_pt") or "").strip()

    if (
        corrected_sentence
        and corrected_sentence.lower().rstrip(".!?")
        == user_text.strip().lower().rstrip(".!?")
    ):
        corrected_sentence = None
        explanation_pt = None

    return {
        "corrected_sentence": corrected_sentence,
        "explanation_pt": explanation_pt,
        "reply": reply_text,
        "reply_pt": reply_pt,
    }


def _extract_ai_tutor_data(data: dict, user_text: str, history_snapshot: list[dict]) -> dict:
    choice = (data.get("choices") or [{}])[0]
    message = choice.get("message") or {}
    tool_calls = message.get("tool_calls") or []

    for tc in tool_calls:
        fn = tc.get("function") or {}
        if fn.get("name") == "execute_python_workflow":
            raw_args = fn.get("arguments") or "{}"
            parsed_args = (
                _parse_first_json_object(raw_args)
                if isinstance(raw_args, str)
                else raw_args
            )
            code = parsed_args.get("code", "")
            return execute_python_sandbox(code, user_text, history_snapshot)

    content = (message.get("content") or "").strip()
    if content:
        if "submit_tutor_reply" in content and not content.lstrip().startswith("{"):
            return execute_python_sandbox(content, user_text, history_snapshot)
        return _parse_first_json_object(content)

    raise ValueError("Nenhuma chamada execute_python_workflow ou JSON válido retornado pelo modelo.")


@app.get("/api/health")
async def health():
    try:
        r = await http_client.get(f"{MAGNITUDE_BASE_URL}/models", timeout=HEALTH_TIMEOUT_SECONDS)
        models = r.json().get("data", []) if r.is_success else []
        names = [m.get("id") for m in models if isinstance(m, dict)]
    except Exception as exc:
        return {
            "ok": False,
            "error": str(exc),
            "chat_url": chat_endpoint(),
            "mode": "code-mode-python",
        }

    return {
        "ok": True,
        "mode": "code-mode-python",
        "chat_url": chat_endpoint(),
        "configured_model": MAGNITUDE_MODEL,
        "available_models": names,
    }


@app.post("/api/chat-audio")
async def chat_audio(
    audio: UploadFile = File(...),
    scenario: str = Form("free"),
    level: str = Form("intermediate"),
    voice: str = Form("en-US-JennyNeural"),
    language: str = Form("en"),
):
    lang = "it" if language == "it" else "en"
    lang_tag = "Italian" if lang == "it" else "English"

    if lang == "it" and not voice.startswith("it-"):
        active_voice = "it-IT-ElsaNeural"
    elif lang == "en" and not voice.startswith("en-"):
        active_voice = "en-US-JennyNeural"
    else:
        active_voice = voice

    async with history_lock:
        new_sys_prompt = build_system_prompt(scenario, level, lang)
        if not conversation_history or conversation_history[0]["content"] != new_sys_prompt:
            conversation_history.clear()
            conversation_history.append({"role": "system", "content": new_sys_prompt})
        elif len(conversation_history) > 5:
            del conversation_history[1:-4]

        history_snapshot = [dict(item) for item in conversation_history]

    with tempfile.NamedTemporaryFile(delete=False, suffix=".webm") as tmp:
        tmp.write(await audio.read())
        tmp_path = tmp.name

    try:
        user_text = await run_in_threadpool(_transcribe, tmp_path, lang)

        if not user_text:
            return {"error": "Não consegui ouvir nada. Tente falar mais perto do microfone."}

        request_messages = [
            *history_snapshot,
            {
                "role": "user",
                "content": f"[Target Language: {lang_tag} — respond strictly in {lang_tag}] {user_text}",
            },
        ]

        payload = {
            "model": MAGNITUDE_MODEL,
            "messages": request_messages,
            "tools": CODE_MODE_TOOLS,
            "tool_choice": {
                "type": "function",
                "function": {"name": "execute_python_workflow"},
            },
            "temperature": 0.3,
            "max_tokens": 1800,
            "stream": False,
            "reasoning": {"enabled": False},
        }

        ai_data = None
        last_error_msg = ""
        for attempt in range(2):
            try:
                res = await http_client.post(
                    chat_endpoint(),
                    json=payload,
                    headers=headers(),
                )
                res.raise_for_status()
            except httpx.ConnectError:
                return {
                    "error": f"Servidor IA não acessível em {chat_endpoint()}. "
                             "Confira se o llama-server está rodando e use /api/health."
                }
            except httpx.TimeoutException:
                return {"error": f"Tempo limite excedido ao consultar {chat_endpoint()}."}
            except httpx.HTTPStatusError as exc:
                body = exc.response.text[:300] if exc.response is not None else ""
                return {
                    "error": f"Erro do servidor ({exc.response.status_code}): {body}"
                }

            try:
                ai_data = await run_in_threadpool(
                    _extract_ai_tutor_data,
                    res.json(),
                    user_text,
                    history_snapshot,
                )
                break
            except Exception as exc:
                last_error_msg = str(exc)
                log.warning(
                    "Tentativa %d falhou na sandbox Code Mode (%s)",
                    attempt + 1,
                    exc,
                )
                if attempt == 0:
                    await asyncio.sleep(0.5)
                    continue
                log.warning("Traceback final:\n%s", traceback.format_exc())
                return {
                    "error": f"Falha ao executar workflow Code Mode: {last_error_msg}",
                    "raw": res.text[:500],
                }

        tutor_result = _normalize_tutor_result(ai_data, user_text, lang)

        corrected_sentence = tutor_result["corrected_sentence"]
        explanation_pt = tutor_result["explanation_pt"]
        reply_text = tutor_result["reply"]
        reply_pt = tutor_result["reply_pt"]

        correction_prefix = "Piccola correzione:" if lang == "it" else "Small correction:"
        spoken_reply = (
            f"{correction_prefix} {corrected_sentence}. {reply_text}"
            if corrected_sentence
            else reply_text
        )

        async with history_lock:
            if conversation_history and conversation_history[0]["content"] == new_sys_prompt:
                conversation_history.append({"role": "user", "content": user_text})
                conversation_history.append({
                    "role": "assistant",
                    "content": json.dumps({
                        "corrected_sentence": corrected_sentence or "",
                        "explanation_pt": explanation_pt or "",
                        "reply": reply_text,
                        "reply_pt": reply_pt,
                    }, ensure_ascii=False),
                })

        # TTS em memória: acumula os chunks do stream sem tocar disco,
        # eliminando a escrita/leitura do arquivo .mp3 intermediário.
        audio_chunks: list[bytes] = []
        async for chunk in edge_tts.Communicate(spoken_reply, active_voice).stream():
            if chunk["type"] == "audio":
                audio_chunks.append(chunk["data"])

        if not audio_chunks:
            return {"error": "Falha ao sintetizar o áudio de resposta."}

        audio_base64 = base64.b64encode(b"".join(audio_chunks)).decode("utf-8")

        return {
            "user_text": user_text,
            "corrected_sentence": corrected_sentence,
            "explanation_pt": explanation_pt,
            "reply": reply_text,
            "reply_pt": reply_pt,
            "audio_base64": audio_base64,
        }

    finally:
        Path(tmp_path).unlink(missing_ok=True)


@app.post("/api/reset")
async def reset_chat(
    scenario: str = Form("free"),
    level: str = Form("intermediate"),
    language: str = Form("en"),
):
    lang = "it" if language == "it" else "en"
    async with history_lock:
        conversation_history.clear()
        conversation_history.append({
            "role": "system",
            "content": build_system_prompt(scenario, level, lang),
        })
    return {"status": "ok"}
