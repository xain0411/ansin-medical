"""
backend/llm.py — 新功能共用的 Claude API 呼叫（結構化 JSON 輸出）

模型可用環境變數 LLM_MODEL 覆寫（預設 claude-opus-5-5）。
沒有 ANTHROPIC_API_KEY（或 `ant auth login` 憑證）時，呼叫會丟出 LLMUnavailable，
由呼叫端決定保守的備援行為。
"""
from __future__ import annotations

import json
import os

import anthropic

LLM_MODEL = os.getenv("LLM_MODEL", "claude-opus-5-5")


class LLMUnavailable(Exception):
    """API 金鑰未設定、連線失敗、或模型拒答。"""


_client: anthropic.Anthropic | None = None


def _get_client() -> anthropic.Anthropic:
    global _client
    if _client is None:
        try:
            _client = anthropic.Anthropic()
        except Exception as e:  # 沒有任何憑證時 SDK 會在這裡報錯
            raise LLMUnavailable(f"Claude API 憑證未設定：{e}") from e
    return _client


def call_json(system: str, messages: list[dict], schema: dict,
              effort: str = "low", max_tokens: int = 4000) -> dict:
    """呼叫 Claude 並依 JSON Schema 回傳 dict。"""
    client = _get_client()
    try:
        resp = client.beta.messages.create(
            model=LLM_MODEL,
            max_tokens=max_tokens,
            system=system,
            messages=messages,
            output_config={
                "effort": effort,
                "format": {"type": "json_schema", "schema": schema},
            },
            # 若主模型拒答，由伺服器端自動改用備援模型
            betas=["server-side-fallback-2026-07-01"],
            extra_body={"fallbacks": "default"},
        )
    except anthropic.AuthenticationError as e:
        raise LLMUnavailable("Claude API 金鑰無效") from e
    except anthropic.RateLimitError as e:
        raise LLMUnavailable("Claude API 用量達上限，請稍後再試") from e
    except anthropic.APIConnectionError as e:
        raise LLMUnavailable("無法連線到 Claude API") from e
    except anthropic.APIStatusError as e:
        raise LLMUnavailable(f"Claude API 錯誤（{e.status_code}）：{e.message}") from e
    except TypeError as e:  # SDK 找不到任何憑證時在送出請求時報此錯
        raise LLMUnavailable("Claude API 金鑰未設定（請在 .env 加入 ANTHROPIC_API_KEY）") from e

    if resp.stop_reason == "refusal":
        raise LLMUnavailable("模型拒絕回應此內容")
    text = next((b.text for b in resp.content if b.type == "text"), "")
    try:
        return json.loads(text)
    except json.JSONDecodeError as e:
        raise LLMUnavailable("模型回傳格式錯誤") from e
