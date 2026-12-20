/** Telegram delivery via Bot API (free). Token comes from the server environment only. */
import { RUNTIME_ENV } from './config.ts';
const envValue = (name: string): string | undefined => RUNTIME_ENV[name] ?? process.env[name];
export function telegramConfigured(): boolean {
  return Boolean((envValue('TELEGRAM_BOT_TOKEN') || '').trim());
}

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function sendTelegram(chatId: string, text: string): Promise<boolean> {
  const token = (envValue('TELEGRAM_BOT_TOKEN') || '').trim();
  if (!token || !chatId) return false;
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function sendTelegramMany(messages: Array<{ chatId: string; text: string }>): Promise<number> {
  let sent = 0;
  for (let index = 0; index < messages.length; index += 8) {
    const batch = messages.slice(index, index + 8);
    const results = await Promise.all(batch.map((message) => sendTelegram(message.chatId, escapeHtml(message.text))));
    sent += results.filter(Boolean).length;
  }
  return sent;
}
