import { useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import type { ProjectAuthor, ProjectView } from "../types";

function formatPhotoCount(count: number) {
  if (count === 1) return "zdjęcie";
  if (count >= 2 && count <= 4) return "zdjęcia";
  return "zdjęć";
}

function ProjectAuthorAvatar({ author, className = "" }: { author: ProjectAuthor; className?: string }) {
  return (
    <span className={`project-author-avatar ${className}`}>
      {author.avatarUrl
        ? <img src={author.avatarUrl} alt="" />
        : author.displayName.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function ProjectsShowcase() {
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectView | null>(null);
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  const [isImageExpanded, setIsImageExpanded] = useState(false);
  const [authorFilter, setAuthorFilter] = useState("all");
  const [error, setError] = useState("");
  const modalRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const imageLightboxCloseRef = useRef<HTMLButtonElement>(null);
  const imageExpandedRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  imageExpandedRef.current = isImageExpanded;

  useEffect(() => {
    let active = true;

    fetch("/api/projects")
      .then(async (response) => {
        if (!response.ok) throw new Error("Nie udało się wczytać realizacji.");
        return response.json() as Promise<{ projects: ProjectView[] }>;
      })
      .then((data) => {
        if (active) setProjects(data.projects);
      })
      .catch(() => {
        if (active) setError("Nie udało się wczytać realizacji. Odśwież stronę, aby spróbować ponownie.");
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!projects.length || !("IntersectionObserver" in window)) return;

    const cards = document.querySelectorAll<HTMLElement>(".portfolio-card");
    const observer = new IntersectionObserver((entries, currentObserver) => {
      entries.forEach((entry) => {
        if (!(entry.target instanceof HTMLElement) || !entry.isIntersecting) return;
        entry.target.classList.add("is-revealed");
        currentObserver.unobserve(entry.target);
      });
    }, { threshold: 0.14, rootMargin: "0px 0px -36px 0px" });

    cards.forEach((card, index) => {
      card.style.setProperty("--reveal-delay", `${(index % 3) * 90}ms`);
      card.classList.add("scroll-reveal");
      observer.observe(card);
    });

    return () => observer.disconnect();
  }, [projects, authorFilter]);

  useEffect(() => {
    if (!activeProject) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (imageExpandedRef.current) return;
        setActiveProject(null);
      } else if (event.key === "Tab" && modalRef.current) {
        if (imageExpandedRef.current) return;
        const focusableElements = modalRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
        );
        const firstElement = focusableElements[0];
        const lastElement = focusableElements[focusableElements.length - 1];
        if (!firstElement || !lastElement) return;
        if (event.shiftKey && (document.activeElement === firstElement || !modalRef.current.contains(document.activeElement))) {
          event.preventDefault();
          lastElement.focus();
        } else if (!event.shiftKey && (document.activeElement === lastElement || !modalRef.current.contains(document.activeElement))) {
          event.preventDefault();
          firstElement.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      triggerRef.current?.focus();
    };
  }, [activeProject]);

  useEffect(() => {
    if (!isImageExpanded) return;

    const previouslyFocused = document.activeElement;
    imageLightboxCloseRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsImageExpanded(false);
      } else if (event.key === "Tab") {
        event.preventDefault();
        imageLightboxCloseRef.current?.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
    };
  }, [isImageExpanded]);

  const openProject = (project: ProjectView, event: MouseEvent<HTMLButtonElement>) => {
    triggerRef.current = event.currentTarget;
    setActiveImageIndex(0);
    setIsImageExpanded(false);
    setActiveProject(project);
    void fetch("/api/analytics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "project_view", projectId: project.id }),
    }).catch((error: unknown) => console.error("Could not record project view:", error));
  };

  const closeProject = () => {
    setIsImageExpanded(false);
    setActiveProject(null);
  };
  const authors = [...new Map(projects.map((project) => [project.author.id, project.author])).values()];
  const visibleProjects = authorFilter === "all"
    ? projects
    : projects.filter((project) => project.author.id === authorFilter);

  if (!projects.length && !error) return null;

  return (
    <>
      <section className="section portfolio" id="realizacje" aria-labelledby="realizations-title">
        <div className="section-heading">
          <span className="tag">NASZE PRACE</span>
          <h2 id="realizations-title">Zrealizowane projekty</h2>
          <p>Wybrane projekty stworzone przez Codly Studio.</p>
        </div>
        {error ? <p className="projects-error" role="status">{error}</p> : (
          <>
            <div className="project-author-filters" aria-label="Filtruj projekty według autora">
              <button
                type="button"
                className={`project-author-filter${authorFilter === "all" ? " is-active" : ""}`}
                aria-pressed={authorFilter === "all"}
                onClick={() => setAuthorFilter("all")}
              >Wszyscy</button>
              {authors.map((author) => (
                <button
                  type="button"
                  className={`project-author-filter${authorFilter === author.id ? " is-active" : ""}`}
                  aria-pressed={authorFilter === author.id}
                  key={author.id}
                  onClick={() => setAuthorFilter(author.id)}
                >
                  <ProjectAuthorAvatar author={author} />
                  {author.displayName}
                </button>
              ))}
            </div>
            <div className={`portfolio-grid${visibleProjects.length === 1 ? " portfolio-grid--featured" : ""}`}>
              {visibleProjects.map((project) => (
                <article className="portfolio-card" key={project.id}>
                  <div className="portfolio-upload-preview">
                    <button
                      className="portfolio-image-open"
                      type="button"
                      aria-label={`Otwórz galerię zdjęć projektu ${project.name}`}
                      onClick={(event) => openProject(project, event)}
                    >
                      <img src={project.images[0]} alt={project.imageAltTexts[0] || project.name} loading="lazy" />
                      {project.isFeatured && <span className="project-featured-badge"><i className="fi-rr-star" aria-hidden="true" /> Wyróżniony projekt</span>}
                      <span className="project-image-action"><i className="fi-rr-picture" aria-hidden="true" /> Zobacz galerię</span>
                    </button>
                    {project.images.length > 1 && (
                      <span className="project-photo-count" aria-label={`${project.images.length} ${formatPhotoCount(project.images.length)}`}>
                        <i className="fi-rr-picture" aria-hidden="true" /> {project.images.length}
                      </span>
                    )}
                  </div>
                  <div className="portfolio-card-content">
                    <div className="portfolio-card-meta">
                      <span>{project.type}</span>
                      <span>CODLY</span>
                    </div>
                    <h3>{project.name}</h3>
                    <p>{project.description}</p>
                    <div className="project-card-author">
                      <ProjectAuthorAvatar author={project.author} />
                      <span>{project.author.displayName}</span>
                    </div>
                    <button className="project-card-open" type="button" onClick={(event) => openProject(project, event)}>
                      Szczegóły realizacji
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      {activeProject && createPortal(
        <div
          className="project-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeProject();
          }}
        >
          <div
            ref={modalRef}
            className="project-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`project-modal-title-${activeProject.id}`}
            tabIndex={-1}
          >
            <div className="project-modal-header">
              <span className="project-modal-type">{activeProject.type}</span>
              <button
                ref={closeButtonRef}
                className="project-modal-close"
                type="button"
                aria-label="Zamknij podgląd projektu"
                onClick={closeProject}
              >×</button>
            </div>
            <div className="project-modal-layout">
              <div className="project-modal-gallery">
                <div className="project-modal-image-wrap">
                  <button
                    className="project-modal-image-button"
                    type="button"
                    aria-label={`Powiększ zdjęcie ${activeImageIndex + 1} projektu ${activeProject.name}`}
                    onClick={() => setIsImageExpanded(true)}
                  >
                    <img
                      className="project-modal-image"
                      src={activeProject.images[activeImageIndex]}
                      alt={activeProject.imageAltTexts[activeImageIndex] || `${activeProject.name} - zdjęcie ${activeImageIndex + 1}`}
                    />
                  </button>
                </div>
                {activeProject.images.length > 1 && (
                  <div className="project-modal-thumbnails" aria-label="Wybierz zdjęcie">
                    {activeProject.images.map((image, index) => (
                      <button
                        className={`project-modal-thumbnail${index === activeImageIndex ? " is-active" : ""}`}
                        key={image}
                        type="button"
                        aria-label={`Pokaż zdjęcie ${index + 1}`}
                        aria-pressed={index === activeImageIndex}
                        onClick={() => setActiveImageIndex(index)}
                      >
                        <img src={image} alt="" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="project-modal-details">
                <span className="tag">REALIZACJA CODLY STUDIO</span>
                <h2 id={`project-modal-title-${activeProject.id}`}>{activeProject.name}</h2>
                <p>{activeProject.description}</p>
                <div className="project-modal-author">
                  <ProjectAuthorAvatar author={activeProject.author} />
                  <div><small>Dodane przez</small><strong>{activeProject.author.displayName}</strong></div>
                </div>
                <div className="project-modal-photo-total">
                  <i className="fi-rr-picture" aria-hidden="true" />
                  {activeProject.images.length} {formatPhotoCount(activeProject.images.length)} w galerii
                </div>
                <a className="button project-modal-contact" href="#contact" onClick={closeProject}>
                  Porozmawiajmy o projekcie 
                </a>
              </div>
            </div>
            {isImageExpanded && (
              <div
                className="project-image-lightbox"
                role="dialog"
                aria-modal="true"
                aria-label={`Powiększone zdjęcie ${activeImageIndex + 1} projektu ${activeProject.name}`}
                onMouseDown={(event) => {
                  if (event.target === event.currentTarget) setIsImageExpanded(false);
                }}
              >
                <button
                  ref={imageLightboxCloseRef}
                  className="project-modal-close project-image-lightbox-close"
                  type="button"
                  aria-label="Zamknij powiększone zdjęcie"
                  onClick={() => setIsImageExpanded(false)}
                >×</button>
                <img
                  className="project-image-lightbox-image"
                  src={activeProject.images[activeImageIndex]}
                  alt={activeProject.imageAltTexts[activeImageIndex] || `${activeProject.name} - zdjęcie ${activeImageIndex + 1}`}
                />
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export default ProjectsShowcase;
