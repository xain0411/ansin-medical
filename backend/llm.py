"""
backend/llm.py — 所有 AI 文字功能共用的 OpenAI 呼叫

設定（.env）：
  OPENAI_API_KEY   必填
  OPENAI_MODEL     選用，預設 gpt-5-mini

金鑰未設定、額度不足、連線失敗或模型拒答時一律丟出 LLMUnavailable，
由呼叫端決定保守的備援行為（例如訊息直接送給照護團隊）。
"""
from __future__ import annotations

import json
import os

import openai

OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-5-mini")


class LLMUnavailable(Exception):
    """AI 暫時無法使用。"""


_client: openai.OpenAI | None = None


def _get_client() -> openai.OpenAI:
    global _client
    if _client is None:
        try:
            _client = openai.OpenAI()
        except openai.OpenAIError as e:  # 沒有 OPENAI_API_KEY 時在這裡報錯
            raise LLMUnavailable("OpenAI 金鑰未設定（請在 .env 加入 OPENAI_API_KEY）") from e
    return _client


# ── 訊息內容片段（給圖片＋文字的請求用）──────────────────

def text_part(text: str) -> dict:
    return {"type": "text", "text": text}


def image_part(jpeg_base64: str) -> dict:
    return {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{jpeg_base64}"}}


# ── 底層呼叫 ─────────────────────────────────────────────

def _complete(messages: list[dict], *, effort: str, max_tokens: int,
              response_format: dict | None = None) -> str:
    kwargs = {"response_format": response_format} if response_format else {}
    try:
        resp = _get_client().chat.completions.create(
            model=OPENAI_MODEL,
            messages=messages,
            reasoning_effort=effort,
            max_completion_tokens=max_tokens,
            **kwargs,
        )
    except openai.AuthenticationError as e:
        raise LLMUnavailable("OpenAI 金鑰無效") from e
    except openai.RateLimitError as e:  # 也包含額度不足（insufficient_quota）
        raise LLMUnavailable(f"OpenAI 用量或額度不足：{e.message}") from e
    except openai.APIConnectionError as e:
        raise LLMUnavailable("無法連線到 OpenAI") from e
    except openai.APIStatusError as e:
        raise LLMUnavailable(f"OpenAI 錯誤（{e.status_code}）：{e.message}") from e

    choice = resp.choices[0]
    if choice.message.refusal:
        raise LLMUnavailable("模型拒絕回應此內容")
    if choice.finish_reason == "length":
        raise LLMUnavailable("模型回應超過長度上限")
    return (choice.message.content or "").strip()


def _messages(user: str | list[dict], system: str | None) -> list[dict]:
    msgs = [{"role": "system", "content": system}] if system else []
    return msgs + [{"role": "user", "content": user}]


def _parse(text: str) -> dict:
    try:
        return json.loads(text)
    except json.JSONDecodeError as e:
        raise LLMUnavailable("模型回傳格式錯誤") from e


# ── 對外介面 ─────────────────────────────────────────────

def call_text(user: str | list[dict], system: str | None = None,
              effort: str = "low", max_tokens: int = 2000) -> str:
    """回傳一段純文字。user 可以是字串，或 [image_part(...), text_part(...)]。"""
    return _complete(_messages(user, system), effort=effort, max_tokens=max_tokens)


def call_json_object(system: str, user: str, effort: str = "low", max_tokens: int = 2000) -> dict:
    """要求模型輸出 JSON 物件（格式由 system prompt 描述，不強制 schema）。"""
    text = _complete(_messages(user, system), effort=effort, max_tokens=max_tokens,
                     response_format={"type": "json_object"})
    return _parse(text)


def call_json(system: str, messages: list[dict], schema: dict,
              effort: str = "low", max_tokens: int = 4000) -> dict:
    """依 JSON Schema 嚴格輸出（Structured Outputs）。"""
    text = _complete(
        [{"role": "system", "content": system}, *messages],
        effort=effort, max_tokens=max_tokens,
        response_format={"type": "json_schema",
                         "json_schema": {"name": "result", "schema": schema, "strict": True}},
    )
    return _parse(text)
