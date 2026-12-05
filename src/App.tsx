import { useEffect, useState } from "react";
import ChatbotIsland from "./components/ChatbotIsland";
import bannerUrl from "../assets/banner.png";
import logoUrl from "../assets/logo.png";
import ProjectsShowcase from "./components/ProjectsShowcase";
import SupportTicketForm from "./components/SupportTicketForm";
import { defaultSiteContent } from "./siteContent";
import type { SiteContent } from "./types";

function trackAnalytics(event: "page_view" | "contact_click") {
  void fetch("/api/analytics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event }),
  }).catch((error: unknown) => console.error("Could not record analytics event:", error));
}

function App() {
  const [content, setContent] = useState<SiteContent>(defaultSiteContent);
  const [contentError, setContentError] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/site-content")
      .then(async (response) => {
        if (!response.ok) throw new Error("Nie udało się wczytać treści strony.");
        return response.json() as Promise<{ content: SiteContent }>;
      })
      .then((data) => {
        if (active) setContent(data.content);
      })
      .catch((error: unknown) => {
        console.error("Could not load site content:", error);
        if (active) setContentError("Nie udało się wczytać najnowszych treści. Wyświetlamy wersję domyślną.");
      });
    trackAnalytics("page_view");
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const header = document.querySelector("header");
    if (!header) return;

    let lastScroll = window.scrollY;
    const updateNavigation = () => {
      const currentScroll = window.scrollY;

      if (currentScroll < 80 || currentScroll < lastScroll - 5) {
        header.classList.remove("nav-hidden");
      } else if (currentScroll > lastScroll + 5) {
        header.classList.add("nav-hidden");
      }

      lastScroll = currentScroll;
    };

    window.addEventListener("scroll", updateNavigation, { passive: true });
    return () => window.removeEventListener("scroll", updateNavigation);
  }, []);

  useEffect(() => {
    const revealElements = document.querySelectorAll<HTMLElement>(
      ".hero-text, .hero-image, .code-showcase-heading, .code-editor, .section-heading, .portfolio-grid, .card, .process-step, .trust-strip, .about > div, .about > img, .faq-item, .contact > *",
    );
    if (!("IntersectionObserver" in window)) return;

    const observer = new IntersectionObserver((entries, currentObserver) => {
      entries.forEach((entry) => {
        if (!(entry.target instanceof HTMLElement) || !entry.isIntersecting) return;
        const element = entry.target;
        element.classList.add("is-revealed");
        if (element.classList.contains("code-editor")) element.classList.add("is-visible");
        currentObserver.unobserve(element);
      });
    }, { threshold: 0.14, rootMargin: "0px 0px -36px 0px" });

    revealElements.forEach((element) => {
      const siblingIndex = element.parentElement
        ? Array.from(element.parentElement.children).indexOf(element)
        : 0;
      element.style.setProperty("--reveal-delay", `${Math.min(siblingIndex, 4) * 75}ms`);
      element.classList.add("scroll-reveal");
      observer.observe(element);
    });
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <header>
        <nav className="navbar">
          <a className="logo" href="#home" aria-label="Codly - strona główna">
            <img src={logoUrl} alt="" />
            Codly
          </a>
          <div className="nav-links">
            <a href="#home">Start</a>
            <a href="#realizacje">Realizacje</a>
            <a href="#services">Usługi</a>
            <a href="#about">O nas</a>
            <a href="#contact" className="nav-button">Kontakt</a>
          </div>
        </nav>
      </header>

      <main>
        {contentError && <p className="site-content-error" role="status">{contentError}</p>}
        <section className="hero" id="home">
          <div className="hero-text">
            <span className="tag">{content.hero.tag}</span>
            <h1>
              {content.hero.title}{" "}
              <span>{content.hero.highlight}</span>
            </h1>
            <p>{content.hero.description}</p>
            <a href="#contact" className="button" onClick={() => trackAnalytics("contact_click")}>{content.hero.button}</a>
          </div>
          <div className="hero-image">
            <img src={bannerUrl} alt="Codly Studio" />
          </div>
        </section>

        <section className="code-showcase" aria-labelledby="code-showcase-title">
          <div className="code-showcase-heading">
            <div>
              <span className="tag">OD POMYSŁU DO DZIAŁAJĄCEGO PRODUKTU</span>
              <h2 id="code-showcase-title">Kod, który robi swoją robotę.</h2>
            </div>
            <span className="code-language">PRZYKŁAD · DISCORD.JS</span>
          </div>
          <div
            className="code-editor"
            aria-label="Przykładowy kod komendy projekt w JavaScript."
          >
            <div className="code-editor-bar">
              <div className="code-editor-dots" aria-hidden="true"><span /><span /><span /></div>
              <span className="code-editor-tab">projekt.js</span>
              <span className="code-editor-label">Codly Studio</span>
            </div>
            <pre><code>
              <span className="code-line"><span className="code-keyword">const</span> {"{ "}<span className="code-variable">SlashCommandBuilder</span>{" }"} = <span className="code-function">require</span>(<span className="code-string">'discord.js'</span>);</span>{"\n"}
              <span className="code-line" />{"\n"}
              <span className="code-line"><span className="code-keyword">module</span>.<span className="code-property">exports</span> = {"{"}</span>{"\n"}
              <span className="code-line">  <span className="code-property">data</span>: <span className="code-keyword">new</span> <span className="code-variable">SlashCommandBuilder</span>()</span>{"\n"}
              <span className="code-line">    .<span className="code-function">setName</span>(<span className="code-string">'projekt'</span>)</span>{"\n"}
              <span className="code-line">    .<span className="code-function">setDescription</span>(<span className="code-string">'Rozpocznij nowy projekt'</span>),</span>{"\n"}
              <span className="code-line">  <span className="code-keyword">async</span> <span className="code-function">execute</span>(<span className="code-variable">interaction</span>) {"{"}</span>{"\n"}
              <span className="code-line">    <span className="code-keyword">await</span> <span className="code-variable">interaction</span>.<span className="code-function">reply</span>(<span className="code-string">'Siemka, jaki projekt zaczynamy? 😊'</span>);</span>{"\n"}
              <span className="code-line">  {"},"}</span>{"\n"}
              <span className="code-line">{"};"}</span>
            </code></pre>
          </div>
        </section>

        <ProjectsShowcase />

        <section className="section services" id="services" aria-labelledby="services-title">
          <div className="section-heading">
            <span className="tag">{content.services.tag}</span>
            <h2 id="services-title">{content.services.title}</h2>
            <p>{content.services.description}</p>
          </div>
          <div className="cards">
            {content.services.cards.map((service, index) => (
              <article className="card" key={`${service.title}-${index}`}>
                <div className="card-icon" aria-hidden="true">
                  <i className={index === 0 ? "fi-rr-globe" : index === 1 ? "fi-rr-pen-nib" : "fi-rr-laptop-code"} />
                </div>
                <h3>{service.title}</h3>
                <p>{service.description}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="section process" aria-labelledby="process-title">
          <div className="section-heading">
            <span className="tag">PROSTY PROCES</span>
            <h2 id="process-title">Od pomysłu do gotowego projektu</h2>
            <p>Wiesz, co dzieje się na każdym etapie - bez zgadywania i niepotrzebnego chaosu.</p>
          </div>
          <div className="process-grid">
            <article className="process-step"><span className="process-number">01</span><div className="process-icon" aria-hidden="true"><i className="fi-rr-comment-alt" /></div><h3>Poznajemy pomysł</h3><p>Ustalamy cel, potrzeby i najważniejsze funkcje projektu.</p></article>
            <article className="process-step"><span className="process-number">02</span><div className="process-icon" aria-hidden="true"><i className="fi-rr-pen-nib" /></div><h3>Projektujemy i tworzymy</h3><p>Dobieramy wygląd i rozwiązania do charakteru Twojego pomysłu.</p></article>
            <article className="process-step"><span className="process-number">03</span><div className="process-icon" aria-hidden="true"><i className="fi-rr-shield-check" /></div><h3>Testujemy i oddajemy</h3><p>Sprawdzamy działanie, wprowadzamy ustalone poprawki i przekazujemy gotowy projekt.</p></article>
          </div>
          <div className="trust-strip" aria-label="Nasze zasady współpracy">
            <div><i className="fi-rr-check" aria-hidden="true" /><strong>Jasne ustalenia</strong></div>
            <div><i className="fi-rr-layers" aria-hidden="true" /><strong>Rozwiązania dopasowane do projektu</strong></div>
            <div><i className="fi-rr-shield-check" aria-hidden="true" /><strong>Testy przed oddaniem</strong></div>
          </div>
        </section>

        <section className="section about" id="about">
          <div>
            <span className="tag">KIM JESTEŚMY?</span>
            <h2>Poznaj Codly Studio</h2>
            <p>Jesteśmy młodym zespołem studentów, którzy rozwijają własne studio programistyczne. Tworzymy strony internetowe, boty Discord oraz skrypty do gier, takich jak FiveM i Minecraft. Stawiamy na rozwiązania dopasowane do pomysłu i jasny kontakt na każdym etapie współpracy.</p>
          </div>
          <div className="about-visual" aria-hidden="true">
            <span className="about-visual-orbit about-visual-orbit--outer" />
            <span className="about-visual-orbit about-visual-orbit--inner" />
            <div className="about-float about-float--web">
              <span className="about-float-icon"><i className="fi-rr-code-simple" /></span>
              <span><strong>STRONY WWW</strong><small>projektowanie i wdrożenia</small></span>
            </div>
            <div className="about-float about-float--discord">
              <span className="about-float-icon"><i className="fi-rr-comment-alt" /></span>
              <span><strong>BOTY DISCORD</strong><small>rozwiązania dla społeczności</small></span>
            </div>
            <img src={logoUrl} alt="" />
          </div>
        </section>

        <section className="section faq" aria-labelledby="faq-title">
          <div className="section-heading">
            <span className="tag">FAQ</span>
            <h2 id="faq-title">Masz pytania?</h2>
            <p>Kilka krótkich odpowiedzi przed startem współpracy.</p>
          </div>
          <div className="faq-list">
            {content.faq.map((item) => (
              <details className="faq-item" key={item.question}>
                <summary><span>{item.question}</span><span className="faq-icon" aria-hidden="true"><i className="fi-rr-plus" /></span></summary>
                <div className="faq-answer"><div><p>{item.answer}</p></div></div>
              </details>
            ))}
          </div>
        </section>

        <section className="section contact" id="contact">
          <div className="contact-copy">
            <span className="tag">{content.contact.tag}</span>
            <h2>{content.contact.title}</h2>
            <p>{content.contact.description}</p>
            <a href={content.contact.discordUrl} target="_blank" rel="noopener noreferrer" className="button" onClick={() => trackAnalytics("contact_click")}>
              <i className="fi-rr-comment-alt" aria-hidden="true" />
              Porozmawiajmy o projekcie
            </a>
            {content.contact.email && (
              <a className="contact-email-link" href={`mailto:${content.contact.email}`} onClick={() => trackAnalytics("contact_click")}>
                <i className="fi-rr-envelope" aria-hidden="true" /> {content.contact.email}
              </a>
            )}
          </div>
          <div className="contact-offerings" aria-labelledby="contact-offerings-title">
            <span className="contact-offerings-label" id="contact-offerings-title">W CZYM MOŻEMY POMÓC</span>
            <ul>
              <li><span><i className="fi-rr-globe" aria-hidden="true" /></span><strong>Strony internetowe</strong></li>
              <li><span><i className="fi-rr-pen-nib" aria-hidden="true" /></span><strong>Projektowanie interfejsów</strong></li>
              <li><span><i className="fi-rr-laptop-code" aria-hidden="true" /></span><strong>Boty Discord i skrypty</strong></li>
            </ul>
          </div>
        </section>
        <SupportTicketForm />
      </main>

      <footer>
        <p>© 2026 Codly Studio. Wszystkie prawa zastrzeżone.</p>
      </footer>
      <ChatbotIsland />
    </>
  );
}

export default App;
