<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

type ChatResponse = {
  reply?: unknown;
  error?: unknown;
};

const isOpen = ref(false);
const input = ref("");
const isSending = ref(false);
const messages = ref<ChatMessage[]>([]);
const inputElement = ref<HTMLInputElement | null>(null);
const messagesElement = ref<HTMLDivElement | null>(null);
const chatHistory: ChatMessage[] = [];

function scrollMessagesToBottom() {
  if (messagesElement.value) {
    messagesElement.value.scrollTop = messagesElement.value.scrollHeight;
  }
}

async function openChat(open: boolean) {
  isOpen.value = open;
  if (open) {
    await nextTick();
    inputElement.value?.focus();
  }
}

async function sendMessage(message: string) {
  const cleanMessage = message.trim();
  if (!cleanMessage || isSending.value) return;

  messages.value.push({ role: "user", content: cleanMessage });
  input.value = "";
  isSending.value = true;
  chatHistory.push({ role: "user", content: cleanMessage });
  await nextTick();
  scrollMessagesToBottom();

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: chatHistory.slice(-10) }),
    });

    let result: ChatResponse;
    try {
      result = await response.json() as ChatResponse;
    } catch {
      throw new Error("Serwer zwrócił pustą lub nieprawidłową odpowiedź. Uruchom stronę przez npm run dev i spróbuj ponownie.");
    }

    if (!response.ok) {
      throw new Error(typeof result.error === "string" ? result.error : "Nie udało się połączyć z asystentem.");
    }
    if (typeof result.reply !== "string" || !result.reply.trim()) {
      throw new Error("Asystent nie zwrócił odpowiedzi. Spróbuj ponownie.");
    }

    const reply = result.reply.trim();
    chatHistory.push({ role: "assistant", content: reply });
    if (chatHistory.length > 10) chatHistory.splice(0, chatHistory.length - 10);
    messages.value.push({ role: "assistant", content: reply });
  } catch (error) {
    chatHistory.pop();
    const errorMessage = error instanceof Error
      ? error.message
      : "Wystąpił nieoczekiwany błąd. Spróbuj ponownie.";
    messages.value.push({ role: "assistant", content: errorMessage });
  } finally {
    isSending.value = false;
    await nextTick();
    scrollMessagesToBottom();
    inputElement.value?.focus();
  }
}

function handleSubmit(event: Event) {
  event.preventDefault();
  void sendMessage(input.value);
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && isOpen.value) {
    void openChat(false);
    document.querySelector<HTMLButtonElement>(".chatbot-toggle")?.focus();
  }
}

onMounted(() => document.addEventListener("keydown", handleKeydown));
onBeforeUnmount(() => document.removeEventListener("keydown", handleKeydown));
</script>

<template>
  <div class="chatbot">
    <section
      id="chatbot-panel"
      class="chatbot-panel"
      aria-label="Czat Codly AI"
      :hidden="!isOpen"
    >
      <div class="chatbot-header">
        <div class="chatbot-avatar" aria-hidden="true">C</div>
        <div class="chatbot-identity">
          <strong>Codly AI</strong>
          <span><i /> Asystent studia</span>
        </div>
        <button class="chatbot-close" type="button" aria-label="Zamknij czat" @click="openChat(false)">×</button>
      </div>
      <div
        ref="messagesElement"
        class="chatbot-messages"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
      >
        <p class="chatbot-message chatbot-message--bot">Siemka! 😊 Masz pomysł na projekt albo pytanie o nasze usługi? Chętnie pomogę.</p>
        <div v-if="messages.length === 0" class="chatbot-suggestions" aria-label="Przykładowe tematy">
          <button type="button" @click="sendMessage('Szukam pomysłu na bota Discord')">🤖 Bot Discord</button>
          <button type="button" @click="sendMessage('Jaką stronę internetową możecie stworzyć?')">💻 Strona WWW</button>
        </div>
        <p
          v-for="(message, index) in messages"
          :key="`${index}-${message.role}`"
          class="chatbot-message"
          :class="`chatbot-message--${message.role === 'user' ? 'user' : 'bot'}`"
        >{{ message.content }}</p>
        <p v-if="isSending" class="chatbot-message chatbot-message--bot chatbot-typing" role="status">Codly pisze...</p>
      </div>
      <form class="chatbot-form" @submit="handleSubmit">
        <label class="visually-hidden" for="chatbot-input">Napisz wiadomość do Codly AI</label>
        <input
          id="chatbot-input"
          ref="inputElement"
          v-model="input"
          type="text"
          placeholder="Napisz wiadomość..."
          maxlength="1200"
          autocomplete="off"
          required
          :disabled="isSending"
        />
        <button class="chatbot-send" type="submit" aria-label="Wyślij wiadomość" :disabled="isSending || !input.trim()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12 20 4l-5 16-3-7-8-1Zm8 1 4-5" /></svg>
        </button>
      </form>
      <p class="chatbot-footnote">Odpowiedzi generuje AI · Groq</p>
    </section>
    <button
      class="chatbot-toggle"
      type="button"
      aria-label="Zapytaj Codly"
      :aria-expanded="isOpen"
      aria-controls="chatbot-panel"
      @click="openChat(!isOpen)"
    >
      <span class="chatbot-toggle-icon" aria-hidden="true"><i class="fi-rr-comment-alt" /></span>
      <span>Zapytaj Codly</span>
      <span class="chatbot-online" aria-label="online" />
    </button>
  </div>
</template>
