import type { SiteContent } from "./types";

export const defaultSiteContent: SiteContent = {
  hero: {
    tag: "CODLY STUDIO · PROJEKTOWANIE I DEVELOPMENT",
    title: "Tworzymy rzeczy, które robią",
    highlight: "wrażenie.",
    description: "Projektujemy nowoczesne strony internetowe, dopracowane interfejsy i rozwiązania cyfrowe, które pomagają rozwijać Twoje pomysły.",
    button: "Rozpocznij współpracę",
  },
  services: {
    tag: "JAK MOŻEMY POMÓC",
    title: "Technologia dopasowana do pomysłu.",
    description: "Od pierwszego szkicu po gotowe rozwiązanie - dobieramy zakres do tego, czego naprawdę potrzebujesz.",
    cards: [
      {
        title: "Strony WWW",
        description: "Projektujemy szybkie, responsywne strony dopasowane do Twojej marki i celów.",
      },
      {
        title: "Web Design",
        description: "Tworzymy czytelne interfejsy i spójny design - od pierwszego szkicu po gotowy produkt.",
      },
      {
        title: "Boty i automatyzacje",
        description: "Budujemy boty Discord i skrypty dopasowane do potrzeb Twojej społeczności lub serwera.",
      },
    ],
  },
  faq: [
    {
      question: "Od czego zależy cena projektu?",
      answer: "Cena zależy od zakresu i potrzebnych funkcji. Po poznaniu pomysłu możemy przygotować indywidualną wycenę.",
    },
    {
      question: "Jak wygląda rozpoczęcie współpracy?",
      answer: "Opowiedz nam, co chcesz stworzyć. Ustalimy cel, najważniejsze funkcje i kolejne kroki.",
    },
    {
      question: "Czy strona będzie działać na telefonie?",
      answer: "Tak - strony przygotowujemy z myślą o różnych ekranach i sprawdzamy ich układ na urządzeniach mobilnych.",
    },
    {
      question: "Czy po oddaniu projektu można go dalej rozwijać?",
      answer: "Tak. Możemy ustalić dalsze poprawki lub nowe funkcje jako kolejny etap prac.",
    },
  ],
  contact: {
    tag: "ZACZNIJMY OD ROZMOWY",
    title: "Masz projekt? Zróbmy z niego coś konkretnego.",
    description: "Opowiedz nam, czego potrzebujesz. Wspólnie ustalimy zakres i najlepszy kolejny krok.",
    discordUrl: "https://discord.gg/wDp5A3UAsP",
    email: "",
  },
};
