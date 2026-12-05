import { useEffect, useRef } from "react";
import { createApp } from "vue";
import Chatbot from "./Chatbot.vue";

function ChatbotIsland() {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const app = createApp(Chatbot);
    app.mount(container);
    return () => app.unmount();
  }, []);

  return <div ref={containerRef} />;
}

export default ChatbotIsland;
