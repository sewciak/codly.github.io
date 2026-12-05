import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type {
  AccountRole,
  AdminUser,
  AnalyticsSummary,
  AuditLogEntry,
  ProjectType,
  ProjectView,
  SiteContent,
  SupportTicket,
  SupportTicketStatus,
} from "../types";
import { defaultSiteContent } from "../siteContent";

const projectTypes: ProjectType[] = ["Strona internetowa", "Bot Discord", "Skrypt do gry"];
const accountRoles: Exclude<AccountRole, "owner">[] = ["admin", "team", "support"];
const roleLabels: Record<AccountRole, string> = {
  owner: "Owner",
  admin: "Admin",
  team: "Team",
  support: "Support",
};
const MAX_PROJECT_IMAGES = 5;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
type SupportTicketView = Omit<SupportTicket, "attachments"> & {
  attachments: (SupportTicket["attachments"][number] & { url: string })[];
};

function formatPhotoCount(count: number) {
  if (count === 1) return "zdjęcie";
  if (count >= 2 && count <= 4) return "zdjęcia";
  return "zdjęć";
}

function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Nie udało się odczytać zdjęcia."));
    };
    reader.onerror = () => reject(new Error("Nie udało się odczytać zdjęcia."));
    reader.readAsDataURL(file);
  });
}

async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error || "Wystąpił błąd. Spróbuj ponownie.");
  return data;
}

function UserAvatar({ user, className = "" }: { user: Pick<AdminUser, "displayName" | "avatarUrl">; className?: string }) {
  return (
    <span className={`admin-avatar ${className}`}>
      {user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : user.displayName.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function AdminPage() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [currentUser, setCurrentUser] = useState<AdminUser | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [currentAccountPassword, setCurrentAccountPassword] = useState("");
  const [newAccountPassword, setNewAccountPassword] = useState("");
  const [confirmAccountPassword, setConfirmAccountPassword] = useState("");
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [contributors, setContributors] = useState<AdminUser[]>([]);
  const [supportTickets, setSupportTickets] = useState<SupportTicketView[]>([]);
  const [siteContent, setSiteContent] = useState<SiteContent>(defaultSiteContent);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [selectedRole, setSelectedRole] = useState<Exclude<AccountRole, "owner">>("team");
  const [projectSearch, setProjectSearch] = useState("");
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [isSavingContent, setIsSavingContent] = useState(false);
  const [imageAltTexts, setImageAltTexts] = useState<string[]>([]);
  const [projectName, setProjectName] = useState("");
  const [projectType, setProjectType] = useState<ProjectType>(projectTypes[0]);
  const [description, setDescription] = useState("");
  const [editingProject, setEditingProject] = useState<ProjectView | null>(null);
  const [keptImageUrls, setKeptImageUrls] = useState<string[]>([]);
  const [newImages, setNewImages] = useState<File[]>([]);
  const [newImagePreviews, setNewImagePreviews] = useState<string[]>([]);
  const imagePreviewsRef = useRef<string[]>([]);
  const [profileName, setProfileName] = useState("");
  const [profileAvatar, setProfileAvatar] = useState<File | null>(null);
  const [profileAvatarPreview, setProfileAvatarPreview] = useState("");
  const [removeProfileAvatar, setRemoveProfileAvatar] = useState(false);
  const profileAvatarPreviewRef = useRef("");
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [generatedPassword, setGeneratedPassword] = useState("");
  const [passwordCopied, setPasswordCopied] = useState(false);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [isSavingProject, setIsSavingProject] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [isCreatingContributor, setIsCreatingContributor] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/session")
      .then((response) => readResponse<{ authenticated: boolean; user?: AdminUser }>(response))
      .then((data) => {
        if (!active) return;
        setAuthenticated(data.authenticated);
        if (data.user) {
          setCurrentUser(data.user);
          setProfileName(data.user.displayName);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setIsError(true);
          setMessage(error instanceof Error ? error.message : "Nie udało się sprawdzić sesji.");
        }
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      imagePreviewsRef.current.forEach((url) => URL.revokeObjectURL(url));
      if (profileAvatarPreviewRef.current) URL.revokeObjectURL(profileAvatarPreviewRef.current);
    };
  }, []);

  const currentUserId = currentUser?.id;
  const currentUserRole = currentUser?.role;
  const hasAdminAccess = currentUserRole === "owner" || currentUserRole === "admin";

  useEffect(() => {
    if (!authenticated || !currentUserId) return;
    let active = true;
    const load = <T,>(url: string, onData: (data: T) => void, fallback: string) => {
      fetch(url)
        .then((response) => readResponse<T>(response))
        .then((data) => {
          if (active) onData(data);
        })
        .catch((error: unknown) => {
          if (!active) return;
          setIsError(true);
          setMessage(error instanceof Error ? error.message : fallback);
        });
    };

    if (currentUserRole !== "support") {
      load<{ projects: ProjectView[] }>("/api/admin/projects", (data) => setProjects(data.projects), "Nie udało się wczytać projektów.");
    } else {
      setProjects([]);
    }
    if (hasAdminAccess) {
      load<{ users: AdminUser[] }>("/api/admin/users", (data) => setContributors(data.users), "Nie udało się wczytać zespołu.");
      load<{ content: SiteContent }>("/api/admin/site-content", (data) => setSiteContent(data.content), "Nie udało się wczytać treści strony.");
      load<{ entries: AuditLogEntry[] }>("/api/admin/audit", (data) => setAuditEntries(data.entries), "Nie udało się wczytać dziennika zmian.");
      load<{ analytics: AnalyticsSummary }>("/api/admin/analytics", (data) => setAnalytics(data.analytics), "Nie udało się wczytać statystyk.");
    } else {
      setContributors([]);
      setAuditEntries([]);
      setAnalytics(null);
    }
    if (currentUserRole === "support" || hasAdminAccess) {
      load<{ tickets: SupportTicketView[] }>("/api/admin/tickets", (data) => setSupportTickets(data.tickets), "Nie udało się wczytać zgłoszeń.");
    } else {
      setSupportTickets([]);
    }

    return () => {
      active = false;
    };
  }, [authenticated, currentUserId, currentUserRole, hasAdminAccess]);

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    setIsError(false);
    setIsLoggingIn(true);
    try {
      await readResponse<{ authenticated: boolean }>(await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      }));
      const session = await readResponse<{ authenticated: boolean; user: AdminUser }>(
        await fetch("/api/admin/session"),
      );
      setAuthenticated(true);
      setCurrentUser(session.user);
      setProfileName(session.user.displayName);
      setPassword("");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Logowanie nie powiodło się.");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleImageChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (keptImageUrls.length + newImages.length + files.length > MAX_PROJECT_IMAGES) {
      event.target.value = "";
      setIsError(true);
      setMessage(`Projekt może mieć maksymalnie ${MAX_PROJECT_IMAGES} zdjęć.`);
      return;
    }
    if (files.some((file) => file.size > MAX_IMAGE_BYTES)) {
      event.target.value = "";
      setIsError(true);
      setMessage("Każde zdjęcie może mieć maksymalnie 4 MB.");
      return;
    }

    const urls = files.map((file) => URL.createObjectURL(file));
    imagePreviewsRef.current = [...imagePreviewsRef.current, ...urls];
    setNewImages((current) => [...current, ...files]);
    setNewImagePreviews((current) => [...current, ...urls]);
    setImageAltTexts((current) => [
      ...current,
      ...files.map((_, index) => `${projectName.trim() || "Projekt"} - zdjęcie ${current.length + index + 1}`),
    ]);
    event.target.value = "";
    setMessage("");
    setIsError(false);
  };

  const removeNewImage = (indexToRemove: number) => {
    const removedUrl = newImagePreviews[indexToRemove];
    if (removedUrl) URL.revokeObjectURL(removedUrl);
    imagePreviewsRef.current = imagePreviewsRef.current.filter((url) => url !== removedUrl);
    setNewImages((current) => current.filter((_, index) => index !== indexToRemove));
    setNewImagePreviews((current) => current.filter((_, index) => index !== indexToRemove));
    setImageAltTexts((current) => current.filter((_, index) => index !== keptImageUrls.length + indexToRemove));
  };

  const removeKeptImage = (urlToRemove: string, indexToRemove: number) => {
    setKeptImageUrls((current) => current.filter((url) => url !== urlToRemove));
    setImageAltTexts((current) => current.filter((_, index) => index !== indexToRemove));
  };

  const updateImageAltText = (index: number, value: string) => {
    setImageAltTexts((current) => current.map((alt, altIndex) => altIndex === index ? value : alt));
  };

  const clearProjectForm = () => {
    imagePreviewsRef.current.forEach((url) => URL.revokeObjectURL(url));
    imagePreviewsRef.current = [];
    setProjectName("");
    setProjectType(projectTypes[0]);
    setDescription("");
    setEditingProject(null);
    setKeptImageUrls([]);
    setNewImages([]);
    setNewImagePreviews([]);
    setImageAltTexts([]);
    const input = document.getElementById("project-images") as HTMLInputElement | null;
    if (input) input.value = "";
  };

  const beginEditProject = (project: ProjectView) => {
    imagePreviewsRef.current.forEach((url) => URL.revokeObjectURL(url));
    imagePreviewsRef.current = [];
    setNewImages([]);
    setNewImagePreviews([]);
    setEditingProject(project);
    setProjectName(project.name);
    setProjectType(project.type);
    setDescription(project.description);
    setKeptImageUrls(project.images);
    setImageAltTexts(project.imageAltTexts);
    setMessage("");
    document.getElementById("project-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleSaveProject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const totalImages = keptImageUrls.length + newImages.length;
    if (totalImages === 0 || totalImages > MAX_PROJECT_IMAGES) {
      setIsError(true);
      setMessage(`Projekt musi mieć od 1 do ${MAX_PROJECT_IMAGES} zdjęć.`);
      return;
    }

    setIsSavingProject(true);
    setMessage("");
    setIsError(false);
    try {
      const imageData = await Promise.all(newImages.map(fileToDataUrl));
      const isEditing = editingProject !== null;
      const response = await fetch(
        isEditing ? `/api/admin/projects/${editingProject.id}` : "/api/admin/projects",
        {
          method: isEditing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: projectName,
            description,
            type: projectType,
            images: imageData,
            keepImageUrls: keptImageUrls,
            imageAltTexts,
            imageOrder: [
              ...keptImageUrls.map((url) => ({ kind: "existing", url })),
              ...newImages.map((_, index) => ({ kind: "new", index })),
            ],
          }),
        },
      );
      const data = await readResponse<{ project: ProjectView }>(response);
      setProjects((current) => isEditing
        ? current.map((project) => project.id === data.project.id ? data.project : project)
        : [data.project, ...current]);
      clearProjectForm();
      setMessage(isEditing ? "Zmiany projektu zostały zapisane." : "Projekt dodany i opublikowany na stronie.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się zapisać projektu.");
    } finally {
      setIsSavingProject(false);
    }
  };

  const handleDeleteProject = async (project: ProjectView) => {
    if (!window.confirm(`Usunąć projekt „${project.name}”?`)) return;
    setMessage("");
    setIsError(false);
    try {
      await readResponse<{ deleted: boolean }>(await fetch(`/api/admin/projects/${project.id}`, {
        method: "DELETE",
      }));
      setProjects((current) => current.filter((item) => item.id !== project.id));
      setSelectedProjectIds((current) => current.filter((id) => id !== project.id));
      if (editingProject?.id === project.id) clearProjectForm();
      setMessage("Projekt został usunięty.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się usunąć projektu.");
    }
  };

  const handleProfileAvatarChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] || null;
    if (file && file.size > MAX_IMAGE_BYTES) {
      setIsError(true);
      setMessage("Zdjęcie profilowe może mieć maksymalnie 4 MB.");
      event.target.value = "";
      return;
    }
    if (profileAvatarPreviewRef.current) URL.revokeObjectURL(profileAvatarPreviewRef.current);
    const preview = file ? URL.createObjectURL(file) : "";
    profileAvatarPreviewRef.current = preview;
    setProfileAvatarPreview(preview);
    setProfileAvatar(file);
    setRemoveProfileAvatar(false);
    setMessage("");
    setIsError(false);
  };

  const handleRemoveProfileAvatar = () => {
    if (profileAvatarPreviewRef.current) URL.revokeObjectURL(profileAvatarPreviewRef.current);
    profileAvatarPreviewRef.current = "";
    setProfileAvatarPreview("");
    setProfileAvatar(null);
    setRemoveProfileAvatar(true);
    const input = document.getElementById("profile-avatar") as HTMLInputElement | null;
    if (input) input.value = "";
  };

  const handleSaveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsSavingProfile(true);
    setMessage("");
    setIsError(false);
    try {
      const payload: { displayName: string; avatar?: string | null } = { displayName: profileName };
      if (profileAvatar) payload.avatar = await fileToDataUrl(profileAvatar);
      else if (removeProfileAvatar) payload.avatar = null;
      const data = await readResponse<{ user: AdminUser }>(await fetch("/api/admin/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      setCurrentUser(data.user);
      setProfileName(data.user.displayName);
      setProjects((current) => current.map((project) => project.authorId === data.user.id
        ? {
          ...project,
          author: {
            id: data.user.id,
            displayName: data.user.displayName,
            avatarUrl: data.user.avatarUrl,
          },
        }
        : project));
      setProfileAvatar(null);
      setRemoveProfileAvatar(false);
      if (profileAvatarPreviewRef.current) URL.revokeObjectURL(profileAvatarPreviewRef.current);
      profileAvatarPreviewRef.current = "";
      setProfileAvatarPreview("");
      const input = document.getElementById("profile-avatar") as HTMLInputElement | null;
      if (input) input.value = "";
      setMessage("Profil został zaktualizowany.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się zapisać profilu.");
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleCreateContributor = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsCreatingContributor(true);
    setMessage("");
    setIsError(false);
    setGeneratedPassword("");
    try {
      const data = await readResponse<{ user: AdminUser; initialPassword: string }>(
        await fetch("/api/admin/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: newUsername, displayName: newDisplayName, role: selectedRole }),
        }),
      );
      setContributors((current) => [data.user, ...current]);
      setGeneratedPassword(data.initialPassword);
      setPasswordCopied(false);
      setNewUsername("");
      setNewDisplayName("");
      setSelectedRole("team");
      setMessage("Konto zostało utworzone. Skopiuj hasło i przekaż je tej osobie.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się utworzyć konta.");
    } finally {
      setIsCreatingContributor(false);
    }
  };

  const handleCopyGeneratedPassword = async () => {
    try {
      await navigator.clipboard.writeText(generatedPassword);
      setPasswordCopied(true);
    } catch {
      setIsError(true);
      setMessage("Nie udało się skopiować hasła. Zaznacz je i skopiuj ręcznie.");
    }
  };

  const handleToggleContributor = async (contributor: AdminUser) => {
    try {
      const data = await readResponse<{ user: AdminUser }>(await fetch(`/api/admin/users/${contributor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !contributor.isActive }),
      }));
      setContributors((current) => current.map((user) => user.id === data.user.id ? data.user : user));
      setMessage(data.user.isActive ? "Konto zostało włączone." : "Konto zostało wyłączone.");
      setIsError(false);
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się zmienić statusu konta.");
    }
  };

  const handleUpdateRole = async (contributor: AdminUser, role: Exclude<AccountRole, "owner">) => {
    try {
      const data = await readResponse<{ user: AdminUser }>(await fetch(`/api/admin/users/${contributor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      }));
      setContributors((current) => current.map((user) => user.id === data.user.id ? data.user : user));
      setIsError(false);
      setMessage(`Zmieniono rolę konta ${data.user.displayName} na ${roleLabels[role]}.`);
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się zmienić roli.");
    }
  };

  const handleSetFeaturedProject = async (projectId: string | null) => {
    try {
      await readResponse<{ featuredProjectId: string | null }>(await fetch("/api/admin/projects/featured", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      }));
      setProjects((current) => current.map((project) => ({ ...project, isFeatured: project.id === projectId })));
      setMessage(projectId ? "Wyróżniony projekt został zaktualizowany." : "Usunięto wyróżnienie projektu.");
      setIsError(false);
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się wyróżnić projektu.");
    }
  };

  const handleMoveProject = async (project: ProjectView, direction: -1 | 1) => {
    const index = projects.findIndex((entry) => entry.id === project.id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= projects.length) return;
    const reordered = [...projects];
    [reordered[index], reordered[nextIndex]] = [reordered[nextIndex], reordered[index]];
    try {
      await readResponse<{ saved: boolean }>(await fetch("/api/admin/projects/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectIds: reordered.map((entry) => entry.id) }),
      }));
      setProjects(reordered);
      setIsError(false);
      setMessage("Kolejność projektów została zapisana.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się zmienić kolejności.");
    }
  };

  const handleBulkDelete = async () => {
    if (!selectedProjectIds.length || !window.confirm(`Usunąć ${selectedProjectIds.length} zaznaczonych projektów?`)) return;
    try {
      const data = await readResponse<{ projectIds: string[] }>(await fetch("/api/admin/projects/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectIds: selectedProjectIds }),
      }));
      setProjects((current) => current.filter((project) => !data.projectIds.includes(project.id)));
      setSelectedProjectIds([]);
      setIsError(false);
      setMessage(`Usunięto ${data.projectIds.length} projektów.`);
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się usunąć zaznaczonych projektów.");
    }
  };

  const handleTicketStatusChange = async (ticket: SupportTicketView, status: SupportTicketStatus) => {
    try {
      const data = await readResponse<{ ticket: SupportTicketView }>(await fetch(`/api/admin/tickets/${ticket.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      }));
      setSupportTickets((current) => current.map((entry) => entry.id === data.ticket.id ? data.ticket : entry));
      setIsError(false);
      setMessage("Status zgłoszenia został zapisany.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się zmienić statusu zgłoszenia.");
    }
  };

  const handleSaveSiteContent = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsSavingContent(true);
    try {
      const data = await readResponse<{ content: SiteContent }>(await fetch("/api/admin/site-content", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(siteContent),
      }));
      setSiteContent(data.content);
      setIsError(false);
      setMessage("Treści strony i dane kontaktowe zostały zapisane.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się zapisać treści strony.");
    } finally {
      setIsSavingContent(false);
    }
  };

  const handleLogout = async () => {
    try {
      await readResponse<{ authenticated: boolean }>(await fetch("/api/admin/logout", { method: "POST" }));
      setAuthenticated(false);
      setCurrentUser(null);
      setProjects([]);
      setContributors([]);
      setSupportTickets([]);
      setSelectedProjectIds([]);
      setGeneratedPassword("");
      setCurrentAccountPassword("");
      setNewAccountPassword("");
      setConfirmAccountPassword("");
      setMessage("");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się wylogować.");
    }
  };

  const handleChangePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    setIsError(false);
    if (newAccountPassword !== confirmAccountPassword) {
      setIsError(true);
      setMessage("Nowe hasła nie są takie same.");
      return;
    }

    setIsChangingPassword(true);
    try {
      await readResponse<{ changed: boolean }>(await fetch("/api/admin/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: currentAccountPassword,
          newPassword: newAccountPassword,
        }),
      }));
      setCurrentAccountPassword("");
      setNewAccountPassword("");
      setConfirmAccountPassword("");
      setMessage("Hasło zostało zmienione. Pozostałe sesje tego konta zostały wylogowane.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się zmienić hasła.");
    } finally {
      setIsChangingPassword(false);
    }
  };

  const projectImageCount = keptImageUrls.length + newImages.length;
  const currentAvatar = profileAvatarPreview || (removeProfileAvatar ? "" : currentUser?.avatarUrl || "");
  const visibleProjects = projects.filter((project) =>
    `${project.name} ${project.description} ${project.type} ${project.author.displayName}`
      .toLocaleLowerCase("pl")
      .includes(projectSearch.trim().toLocaleLowerCase("pl")),
  );

  return (
    <div className="admin-page">
      <div className="admin-topbar">
        <a className="admin-brand" href="/" aria-label="Wróć na stronę Codly">
          <span className="admin-brand-mark">C</span>
          <span>Codly <small>STUDIO</small></span>
        </a>
        <a className="admin-back-link" href="/">Wróć na stronę</a>
      </div>

      {checkingSession ? (
        <main className="admin-loading" role="status">Sprawdzam sesję administratora...</main>
      ) : !authenticated || !currentUser ? (
        <main className="admin-login-wrap">
          <div className="admin-login-layout">
            <section className="admin-login-story" aria-label="Codly Studio">
              <span className="admin-login-status"><i /> TWOJA PRZESTRZEŃ TWÓRCZA</span>
              <div className="admin-login-art" aria-hidden="true">
                <span className="admin-login-orbit admin-login-orbit--outer" />
                <span className="admin-login-orbit admin-login-orbit--inner" />
                <span className="admin-login-art-star admin-login-art-star--one">✦</span>
                <span className="admin-login-art-star admin-login-art-star--two">✧</span>
                <div className="admin-login-art-core"><span>C</span><i /></div>
                <div className="admin-login-float-card admin-login-float-card--top">
                  <span className="admin-login-float-icon"><i className="fi-rr-layers" /></span>
                  <span><strong>Pomysł</strong><small>staje się projektem</small></span>
                </div>
                <div className="admin-login-float-card admin-login-float-card--bottom">
                  <span className="admin-login-float-icon">✳</span>
                  <span><strong>Codly Studio</strong><small>zespół w gotowości</small></span>
                  <i />
                </div>
              </div>
              <div className="admin-login-story-copy">
                <span className="admin-login-kicker">WITAJ W CODLY STUDIO</span>
                <h1>Twórzmy rzeczy,<br /><span>które robią wrażenie.</span></h1>
                <p>Twoje projekty, zespół i kreatywna przestrzeń - wszystko zaczyna się tutaj.</p>
              </div>
              <nav className="admin-login-actions" aria-label="Przydatne linki">
                <a className="admin-login-action" href="/">
                  <i className="fi-rr-globe" aria-hidden="true" /> Strona główna
                </a>
                <a className="admin-login-action admin-login-action--quiet" href="https://discord.gg/wDp5A3UAsP" target="_blank" rel="noopener noreferrer">
                  <i className="fi-rr-envelope" aria-hidden="true" /> Skontaktuj się z nami
                </a>
              </nav>
            </section>

            <section className="admin-login-card" aria-labelledby="admin-login-title">
              <div className="admin-login-card-top">
                <div className="admin-login-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none">
                    <path d="M7 10V7a5 5 0 0 1 10 0v3M5.5 10h13v10h-13z" />
                    <path d="M12 14v2" />
                  </svg>
                </div>
                <span className="admin-login-card-label">PANEL ZESPOŁU <i>01</i></span>
              </div>
              <span className="admin-login-kicker">MIŁO CIĘ WIDZIEĆ</span>
              <h2 id="admin-login-title">Zaloguj się<span>.</span></h2>
              <p>Wprowadź dane swojego konta, aby przejść do panelu.</p>
              <form className="admin-form admin-login-form" onSubmit={handleLogin}>
                <label className="admin-login-field">
                  Login
                  <span className="admin-login-input">
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.5-3.5 3.2-5.5 7-5.5s6.5 2 7 5.5" /></svg>
                    <input
                      autoComplete="username"
                      autoCapitalize="none"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      placeholder="Twój login"
                      required
                    />
                  </span>
                </label>
                <label className="admin-login-field">
                  Hasło
                  <span className="admin-login-input">
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none"><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 1 1 8 0v3" /></svg>
                    <input
                      id="admin-login-password"
                      type={isPasswordVisible ? "text" : "password"}
                      autoComplete="current-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="Wpisz swoje hasło"
                      required
                    />
                    <button
                      className="admin-password-toggle"
                      type="button"
                      aria-label={isPasswordVisible ? "Ukryj hasło" : "Pokaż hasło"}
                      aria-pressed={isPasswordVisible}
                      onClick={() => setIsPasswordVisible((visible) => !visible)}
                    >
                      {isPasswordVisible ? "Ukryj" : "Pokaż"}
                    </button>
                  </span>
                </label>
                {message && <p className={`admin-message${isError ? " is-error" : ""}`} role="status">{message}</p>}
                <button className="button admin-submit admin-login-submit" type="submit" disabled={isLoggingIn}>
                  {isLoggingIn ? "Logowanie..." : "Wejdź do panelu"}
                  <span aria-hidden="true">{isLoggingIn ? "…" : <i className="fi-rr-check" />}</span>
                </button>
              </form>
              <div className="admin-login-note"><i /> <span>Twoje konto jest chronione</span><span className="admin-login-note-divider" /> <span>Bezpieczne logowanie</span></div>
              <div className="admin-login-card-footer"><span>CODLY STUDIO</span><span>DESIGNED TO CREATE <i>✳</i></span></div>
            </section>
          </div>
        </main>
      ) : (
        <main className="admin-dashboard">
          <div className="admin-dashboard-heading">
            <div className="admin-dashboard-welcome">
              <UserAvatar user={currentUser} />
              <div>
                <span className="tag">{roleLabels[currentUser.role].toUpperCase()} · CODLY STUDIO</span>
                <h1>Cześć, {currentUser.displayName}</h1>
                <p>{currentUser.role === "support" ? "Przeglądaj i obsługuj zgłoszenia." : "Zarządzaj swoim profilem i realizacjami."}</p>
              </div>
            </div>
            <button className="admin-logout" type="button" onClick={handleLogout}>Wyloguj się</button>
          </div>
          {message && <p className={`admin-message admin-global-message${isError ? " is-error" : ""}`} role="status">{message}</p>}

          <section className="admin-panel admin-profile-panel">
            <div className="admin-panel-heading">
              <UserAvatar user={{ displayName: profileName || currentUser.displayName, avatarUrl: currentAvatar || null }} className="admin-profile-avatar" />
              <div><h2>Twój profil</h2><p>Ta nazwa i fotografia będą widoczne przy Twoich projektach.</p></div>
            </div>
            <form className="admin-profile-form" onSubmit={handleSaveProfile}>
              <label className="admin-profile-name">
                Nazwa wyświetlana
                <input
                  maxLength={40}
                  value={profileName}
                  onChange={(event) => setProfileName(event.target.value)}
                  required
                />
              </label>
              <label className="admin-profile-file">
                Zdjęcie profilowe
                <input
                  id="profile-avatar"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleProfileAvatarChange}
                />
                <small>PNG, JPG lub WebP · maks. 4 MB</small>
              </label>
              <div className="admin-profile-actions">
                {currentUser.avatarUrl && (
                  <button className="admin-secondary-button" type="button" onClick={handleRemoveProfileAvatar}>
                    Usuń zdjęcie
                  </button>
                )}
                <button className="button admin-small-submit" type="submit" disabled={isSavingProfile}>
                  {isSavingProfile ? "Zapisuję..." : "Zapisz profil"}
                </button>
              </div>
            </form>
          </section>

          <section className="admin-panel admin-password-panel">
            <div className="admin-panel-heading">
              <span className="admin-panel-icon admin-panel-icon--cyan" aria-hidden="true">⌑</span>
              <div><h2>Zmiana hasła</h2><p>Potwierdź obecne hasło i ustaw nowe (minimum 12 znaków).</p></div>
            </div>
            <form className="admin-form admin-password-form" onSubmit={handleChangePassword}>
              <label>
                Obecne hasło
                <input
                  type="password"
                  autoComplete="current-password"
                  maxLength={128}
                  value={currentAccountPassword}
                  onChange={(event) => setCurrentAccountPassword(event.target.value)}
                  required
                />
              </label>
              <label>
                Nowe hasło
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  value={newAccountPassword}
                  onChange={(event) => setNewAccountPassword(event.target.value)}
                  required
                />
              </label>
              <label>
                Powtórz nowe hasło
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  value={confirmAccountPassword}
                  onChange={(event) => setConfirmAccountPassword(event.target.value)}
                  required
                />
              </label>
              <button className="button admin-small-submit" type="submit" disabled={isChangingPassword}>
                {isChangingPassword ? "Zmieniam hasło..." : "Zmień hasło"}
              </button>
            </form>
          </section>

          {hasAdminAccess && (
            <section className="admin-panel admin-team-panel">
              <div className="admin-panel-heading">
                <span className="admin-panel-icon admin-panel-icon--cyan" aria-hidden="true">♙</span>
                <div><h2>Zespół <span className="admin-count">{contributors.length}</span></h2><p>Twórz konta i zarządzaj dostępem współpracowników.</p></div>
              </div>
              <form className="admin-team-form" onSubmit={handleCreateContributor}>
                <label>
                  Login
                  <input
                    autoComplete="off"
                    maxLength={32}
                    minLength={3}
                    pattern="[A-Za-z0-9._-]{3,32}"
                    placeholder="np. nowydev"
                    value={newUsername}
                    onChange={(event) => setNewUsername(event.target.value)}
                    required
                  />
                </label>
                <label>
                  Nazwa wyświetlana
                  <input
                    maxLength={40}
                    minLength={2}
                    placeholder="Imię lub nick"
                    value={newDisplayName}
                    onChange={(event) => setNewDisplayName(event.target.value)}
                    required
                  />
                </label>
                <label>
                  Rola
                  <select value={selectedRole} onChange={(event) => setSelectedRole(event.target.value as Exclude<AccountRole, "owner">)}>
                    {accountRoles.map((role) => <option value={role} key={role}>{roleLabels[role]}</option>)}
                  </select>
                </label>
                <button className="button admin-small-submit" type="submit" disabled={isCreatingContributor}>
                  {isCreatingContributor ? "Tworzę konto..." : "Dodaj osobę"} <span aria-hidden="true">＋</span>
                </button>
              </form>
              <p className="admin-team-hint">Po utworzeniu pokaże się jednorazowe hasło - skopiuj je i przekaż współpracownikowi.</p>
              {generatedPassword && (
                <div className="admin-generated-password">
                  <div><span>Hasło początkowe · pokaż je współpracownikowi</span><code>{generatedPassword}</code></div>
                  <button className="admin-secondary-button" type="button" onClick={handleCopyGeneratedPassword}>
                    {passwordCopied ? "Skopiowano" : "Kopiuj hasło"}
                  </button>
                </div>
              )}
              {contributors.length > 0 && (
                <div className="admin-contributor-list">
                  {contributors.map((contributor) => (
                    <article className={`admin-contributor${contributor.isActive ? "" : " is-disabled"}`} key={contributor.id}>
                      <UserAvatar user={contributor} />
                      <div className="admin-contributor-info">
                        <strong>{contributor.displayName}</strong>
                        <small>@{contributor.username} · {roleLabels[contributor.role]} · {contributor.isActive ? "aktywne konto" : "konto wyłączone"}</small>
                      </div>
                      <select
                        aria-label={`Rola konta ${contributor.displayName}`}
                        value={contributor.role}
                        onChange={(event) => handleUpdateRole(contributor, event.target.value as Exclude<AccountRole, "owner">)}
                      >
                        {accountRoles.map((role) => <option value={role} key={role}>{roleLabels[role]}</option>)}
                      </select>
                      <button
                        className={`admin-secondary-button${contributor.isActive ? " is-danger" : ""}`}
                        type="button"
                        onClick={() => handleToggleContributor(contributor)}
                      >{contributor.isActive ? "Wyłącz" : "Włącz"}</button>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          {currentUser.role !== "support" && <div className="admin-dashboard-grid">
            <section className="admin-panel admin-create-panel" id="project-form">
              <div className="admin-panel-heading">
                <span className="admin-panel-icon" aria-hidden="true">{editingProject ? "✎" : "＋"}</span>
                <div>
                  <h2>{editingProject ? "Edytuj projekt" : "Dodaj projekt"}</h2>
                  <p>{editingProject ? "Zmień opis lub zdjęcia realizacji." : "Opublikuj nową realizację w portfolio."}</p>
                </div>
              </div>
              <form className="admin-form" onSubmit={handleSaveProject}>
                <label>
                  Nazwa projektu
                  <input
                    maxLength={80}
                    placeholder="np. Sklep internetowy dla marki..."
                    value={projectName}
                    onChange={(event) => setProjectName(event.target.value)}
                    required
                  />
                </label>
                <label>
                  Typ projektu
                  <select value={projectType} onChange={(event) => setProjectType(event.target.value as ProjectType)}>
                    {projectTypes.map((type) => <option key={type}>{type}</option>)}
                  </select>
                </label>
                <label>
                  Opis
                  <textarea
                    maxLength={600}
                    placeholder="Napisz krótko, co udało się stworzyć..."
                    rows={4}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    required
                  />
                  <span className="admin-field-hint">{description.length}/600 znaków</span>
                </label>
                <label className="admin-upload-label" htmlFor="project-images">
                  Zdjęcia projektu
                  <span className={`admin-upload-box${projectImageCount ? " has-image" : ""}`}>
                    <span className="admin-upload-prompt">
                      <span className="admin-upload-icon" aria-hidden="true">↑</span>
                      <strong>{projectImageCount ? `Wybrano ${projectImageCount} ${formatPhotoCount(projectImageCount)}` : "Kliknij, aby wybrać zdjęcia"}</strong>
                      <small>Do 5 zdjęć · PNG, JPG lub WebP · maks. 4 MB każde</small>
                    </span>
                  </span>
                  <input
                    id="project-images"
                    className="admin-file-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    onChange={handleImageChange}
                  />
                </label>
                {projectImageCount > 0 && (
                  <div className="admin-image-previews" aria-label="Zdjęcia projektu">
                    {keptImageUrls.map((url, index) => (
                      <div className="admin-image-preview" key={url}>
                        <img src={url} alt={imageAltTexts[index] || `Zapisane zdjęcie ${index + 1}`} />
                        <label className="admin-image-alt">
                          Opis zdjęcia
                          <input
                            maxLength={160}
                            value={imageAltTexts[index] || ""}
                            onChange={(event) => updateImageAltText(index, event.target.value)}
                          />
                        </label>
                        <button
                          className="admin-image-remove"
                          type="button"
                          aria-label={`Usuń zapisane zdjęcie ${index + 1}`}
                          onClick={() => removeKeptImage(url, index)}
                        >×</button>
                      </div>
                    ))}
                    {newImagePreviews.map((url, index) => (
                      <div className="admin-image-preview" key={url}>
                        <img src={url} alt={imageAltTexts[keptImageUrls.length + index] || `Nowe zdjęcie ${index + 1}`} />
                        <label className="admin-image-alt">
                          Opis zdjęcia
                          <input
                            maxLength={160}
                            value={imageAltTexts[keptImageUrls.length + index] || ""}
                            onChange={(event) => updateImageAltText(keptImageUrls.length + index, event.target.value)}
                          />
                        </label>
                        <button
                          className="admin-image-remove"
                          type="button"
                          aria-label={`Usuń nowe zdjęcie ${index + 1}`}
                          onClick={() => removeNewImage(index)}
                        >×</button>
                      </div>
                    ))}
                  </div>
                )}
                <button className="button admin-submit" type="submit" disabled={isSavingProject}>
                  {isSavingProject ? "Zapisuję..." : editingProject ? "Zapisz zmiany" : "Opublikuj projekt"}
                  <span aria-hidden="true"><i className="fi-rr-check" /></span>
                </button>
                {editingProject && (
                  <button className="admin-secondary-button admin-cancel-edit" type="button" onClick={clearProjectForm}>
                    Anuluj edycję
                  </button>
                )}
              </form>
            </section>

            <section className="admin-panel admin-projects-panel">
              <div className="admin-panel-heading">
                <span className="admin-panel-icon admin-panel-icon--cyan" aria-hidden="true">▤</span>
                <div>
                  <h2>{hasAdminAccess ? "Wszystkie projekty" : "Twoje projekty"} <span className="admin-count">{projects.length}</span></h2>
                  <p>{hasAdminAccess ? "Zarządzasz realizacjami całego zespołu." : "Tutaj są projekty przypisane do Twojego konta."}</p>
                </div>
              </div>
              <div className="admin-project-tools">
                <input
                  type="search"
                  aria-label="Szukaj projektów"
                  placeholder="Szukaj projektów..."
                  value={projectSearch}
                  onChange={(event) => setProjectSearch(event.target.value)}
                />
                {selectedProjectIds.length > 0 && (
                  <button className="admin-secondary-button is-danger" type="button" onClick={handleBulkDelete}>
                    Usuń zaznaczone ({selectedProjectIds.length})
                  </button>
                )}
              </div>
              {visibleProjects.length ? (
                <div className="admin-project-list">
                  {visibleProjects.map((project) => (
                    <article className="admin-project-item" key={project.id}>
                      <input
                        className="admin-project-select"
                        type="checkbox"
                        aria-label={`Zaznacz projekt ${project.name}`}
                        checked={selectedProjectIds.includes(project.id)}
                        onChange={(event) => setSelectedProjectIds((current) => event.target.checked
                          ? [...current, project.id]
                          : current.filter((id) => id !== project.id))}
                      />
                      <img src={project.images[0]} alt="" />
                      <div className="admin-project-info">
                        <span>{project.type} · {project.author.displayName}</span>
                        <strong>{project.name}</strong>
                        <small>{project.description}</small>
                      </div>
                      <div className="admin-project-actions">
                        {hasAdminAccess && (
                          <>
                            <button
                              className={`admin-edit-button${project.isFeatured ? " is-featured" : ""}`}
                              type="button"
                              aria-label={project.isFeatured ? "Usuń wyróżnienie projektu" : "Wyróżnij projekt"}
                              aria-pressed={project.isFeatured}
                              onClick={() => handleSetFeaturedProject(project.isFeatured ? null : project.id)}
                            ><i className="fi-rr-star" aria-hidden="true" /></button>
                            <button className="admin-edit-button" type="button" aria-label="Przesuń projekt wyżej" onClick={() => handleMoveProject(project, -1)}>↑</button>
                            <button className="admin-edit-button" type="button" aria-label="Przesuń projekt niżej" onClick={() => handleMoveProject(project, 1)}>↓</button>
                          </>
                        )}
                        <button
                          className="admin-edit-button"
                          type="button"
                          aria-label={`Edytuj projekt ${project.name}`}
                          onClick={() => beginEditProject(project)}
                        >✎</button>
                        <button
                          className="admin-delete-button"
                          type="button"
                          aria-label={`Usuń projekt ${project.name}`}
                          onClick={() => handleDeleteProject(project)}
                        >×</button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="admin-empty-state">
                  <span aria-hidden="true">✧</span>
                  <strong>{projectSearch ? "Nie znaleziono projektów" : "Tu pojawią się Twoje projekty"}</strong>
                  <p>{projectSearch ? "Zmień zapytanie i spróbuj ponownie." : "Dodaj pierwszą realizację za pomocą formularza."}</p>
                </div>
              )}
            </section>
          </div>}

          {(currentUser.role === "support" || hasAdminAccess) && (
            <section className="admin-panel admin-tickets-panel">
              <div className="admin-panel-heading">
                <span className="admin-panel-icon admin-panel-icon--cyan" aria-hidden="true"><i className="fi-rr-inbox" /></span>
                <div>
                  <h2>Zgłoszenia Supportu <span className="admin-count">{supportTickets.filter((ticket) => ticket.status !== "resolved").length}</span></h2>
                  <p>Zgłoszenia trafiają tu bezpośrednio z formularza na stronie.</p>
                </div>
              </div>
              {supportTickets.length ? (
                <div className="admin-ticket-list">
                  {supportTickets.map((ticket) => (
                    <article className={`admin-ticket-card is-${ticket.status}`} key={ticket.id}>
                      <div className="admin-ticket-heading">
                        <div>
                          <span className={`admin-ticket-status admin-ticket-status--${ticket.status}`}>
                            {ticket.status === "open" ? "Nowe" : ticket.status === "in_progress" ? "W trakcie" : "Rozwiązane"}
                          </span>
                          <small>{new Date(ticket.createdAt).toLocaleString("pl-PL")}</small>
                        </div>
                        <label>
                          Status zgłoszenia
                          <select value={ticket.status} onChange={(event) => handleTicketStatusChange(ticket, event.target.value as SupportTicketStatus)}>
                            <option value="open">Nowe</option>
                            <option value="in_progress">W trakcie</option>
                            <option value="resolved">Rozwiązane</option>
                          </select>
                        </label>
                      </div>
                      <div className="admin-ticket-contact">
                        <a href={`mailto:${ticket.email}`}><i className="fi-rr-envelope" aria-hidden="true" />{ticket.email}</a>
                        <span><i className="fi-rr-comment-alt" aria-hidden="true" />{ticket.discordName}</span>
                      </div>
                      <p className="admin-ticket-problem">{ticket.problem}</p>
                      {ticket.attachments.length > 0 && (
                        <div className="admin-ticket-attachments">
                          {ticket.attachments.map((attachment) => (
                            <a href={attachment.url} key={attachment.filename} target="_blank" rel="noopener noreferrer">
                              <img src={attachment.url} alt={attachment.originalName} loading="lazy" />
                              <span>{attachment.originalName}</span>
                            </a>
                          ))}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <div className="admin-empty-state"><span aria-hidden="true">✧</span><strong>Brak zgłoszeń</strong><p>Nowe zgłoszenia pojawią się w tej kolejce.</p></div>
              )}
            </section>
          )}

          {hasAdminAccess && (
            <>
              <section className="admin-panel admin-content-panel">
                <div className="admin-panel-heading">
                  <span className="admin-panel-icon" aria-hidden="true"><i className="fi-rr-edit" /></span>
                  <div><h2>Treści strony</h2><p>Edytuj teksty sekcji, FAQ oraz dane kontaktowe widoczne na stronie.</p></div>
                </div>
                <form className="admin-content-form" onSubmit={handleSaveSiteContent}>
                  <fieldset>
                    <legend>Sekcja główna</legend>
                    <label>Tag<input maxLength={100} value={siteContent.hero.tag} onChange={(event) => setSiteContent((current) => ({ ...current, hero: { ...current.hero, tag: event.target.value } }))} /></label>
                    <label>Tytuł<input maxLength={100} value={siteContent.hero.title} onChange={(event) => setSiteContent((current) => ({ ...current, hero: { ...current.hero, title: event.target.value } }))} /></label>
                    <label>Wyróżniony fragment<input maxLength={60} value={siteContent.hero.highlight} onChange={(event) => setSiteContent((current) => ({ ...current, hero: { ...current.hero, highlight: event.target.value } }))} /></label>
                    <label>Opis<textarea maxLength={400} rows={3} value={siteContent.hero.description} onChange={(event) => setSiteContent((current) => ({ ...current, hero: { ...current.hero, description: event.target.value } }))} /></label>
                    <label>Tekst przycisku<input maxLength={60} value={siteContent.hero.button} onChange={(event) => setSiteContent((current) => ({ ...current, hero: { ...current.hero, button: event.target.value } }))} /></label>
                  </fieldset>
                  <fieldset>
                    <legend>Usługi</legend>
                    <label>Tag<input maxLength={100} value={siteContent.services.tag} onChange={(event) => setSiteContent((current) => ({ ...current, services: { ...current.services, tag: event.target.value } }))} /></label>
                    <label>Tytuł<input maxLength={100} value={siteContent.services.title} onChange={(event) => setSiteContent((current) => ({ ...current, services: { ...current.services, title: event.target.value } }))} /></label>
                    <label>Opis<textarea maxLength={400} rows={3} value={siteContent.services.description} onChange={(event) => setSiteContent((current) => ({ ...current, services: { ...current.services, description: event.target.value } }))} /></label>
                    {siteContent.services.cards.map((card, index) => (
                      <div className="admin-content-row" key={`service-${index}`}>
                        <label>Nazwa usługi<input maxLength={60} value={card.title} onChange={(event) => setSiteContent((current) => ({ ...current, services: { ...current.services, cards: current.services.cards.map((entry, entryIndex) => entryIndex === index ? { ...entry, title: event.target.value } : entry) } }))} /></label>
                        <label>Opis usługi<textarea maxLength={240} rows={2} value={card.description} onChange={(event) => setSiteContent((current) => ({ ...current, services: { ...current.services, cards: current.services.cards.map((entry, entryIndex) => entryIndex === index ? { ...entry, description: event.target.value } : entry) } }))} /></label>
                      </div>
                    ))}
                  </fieldset>
                  <fieldset>
                    <legend>FAQ</legend>
                    {siteContent.faq.map((item, index) => (
                      <div className="admin-content-row" key={`faq-${index}`}>
                        <label>Pytanie<input maxLength={120} value={item.question} onChange={(event) => setSiteContent((current) => ({ ...current, faq: current.faq.map((entry, entryIndex) => entryIndex === index ? { ...entry, question: event.target.value } : entry) }))} /></label>
                        <label>Odpowiedź<textarea maxLength={500} rows={2} value={item.answer} onChange={(event) => setSiteContent((current) => ({ ...current, faq: current.faq.map((entry, entryIndex) => entryIndex === index ? { ...entry, answer: event.target.value } : entry) }))} /></label>
                      </div>
                    ))}
                  </fieldset>
                  <fieldset>
                    <legend>Kontakt</legend>
                    <label>Tag<input maxLength={100} value={siteContent.contact.tag} onChange={(event) => setSiteContent((current) => ({ ...current, contact: { ...current.contact, tag: event.target.value } }))} /></label>
                    <label>Tytuł<input maxLength={120} value={siteContent.contact.title} onChange={(event) => setSiteContent((current) => ({ ...current, contact: { ...current.contact, title: event.target.value } }))} /></label>
                    <label>Opis<textarea maxLength={400} rows={3} value={siteContent.contact.description} onChange={(event) => setSiteContent((current) => ({ ...current, contact: { ...current.contact, description: event.target.value } }))} /></label>
                    <label>Link Discord<input type="url" maxLength={300} value={siteContent.contact.discordUrl} onChange={(event) => setSiteContent((current) => ({ ...current, contact: { ...current.contact, discordUrl: event.target.value } }))} /></label>
                    <label>Adres e-mail<input type="email" maxLength={254} value={siteContent.contact.email} onChange={(event) => setSiteContent((current) => ({ ...current, contact: { ...current.contact, email: event.target.value } }))} /></label>
                  </fieldset>
                  <button className="button admin-small-submit" type="submit" disabled={isSavingContent}>{isSavingContent ? "Zapisuję..." : "Zapisz treści strony"}</button>
                </form>
              </section>

              {analytics && (
                <section className="admin-panel admin-analytics-panel">
                  <div className="admin-panel-heading">
                    <span className="admin-panel-icon admin-panel-icon--cyan" aria-hidden="true"><i className="fi-rr-chart-histogram" /></span>
                    <div><h2>Analityka · ostatnie 30 dni</h2><p>Rzeczywiste zdarzenia ze strony. Statystyki nie zapisują adresów IP.</p></div>
                  </div>
                  <div className="admin-analytics-summary">
                    <article><span>Odsłony strony</span><strong>{analytics.pageViews}</strong></article>
                    <article><span>Odsłony projektów</span><strong>{analytics.projectViews}</strong></article>
                    <article><span>Kliknięcia kontaktu</span><strong>{analytics.contactClicks}</strong></article>
                  </div>
                  <div className="admin-analytics-details">
                    <div>
                      <h3>Najczęściej oglądane projekty</h3>
                      {analytics.topProjects.length ? analytics.topProjects.map((project) => (
                        <p key={project.projectId}><span>{project.projectName}</span><strong>{project.views}</strong></p>
                      )) : <small>Brak zarejestrowanych odsłon projektów.</small>}
                    </div>
                    <div>
                      <h3>Ruch dzienny</h3>
                      <div className="admin-analytics-days">
                        {analytics.daily.slice(-7).map((day) => (
                          <div key={day.date} title={`${day.pageViews} odsłon · ${day.projectViews} projektów · ${day.contactClicks} kontaktów`}>
                            <span>{new Date(`${day.date}T12:00:00`).toLocaleDateString("pl-PL", { weekday: "short" })}</span>
                            <i style={{ height: `${Math.max(4, Math.min(100, day.pageViews))}%` }} />
                            <small>{day.pageViews}</small>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              )}

              <section className="admin-panel admin-audit-panel">
                <div className="admin-panel-heading">
                  <span className="admin-panel-icon" aria-hidden="true"><i className="fi-rr-time-past" /></span>
                  <div><h2>Dziennik zmian</h2><p>Ostatnie operacje wykonane w panelu.</p></div>
                </div>
                {auditEntries.length ? (
                  <div className="admin-audit-list">
                    {auditEntries.map((entry) => (
                      <article key={entry.id}>
                        <span className="admin-audit-mark"><i className="fi-rr-check" /></span>
                        <div><strong>{entry.summary}</strong><small>{entry.actorName} · {new Date(entry.createdAt).toLocaleString("pl-PL")}</small></div>
                      </article>
                    ))}
                  </div>
                ) : <div className="admin-empty-state"><span aria-hidden="true">✧</span><strong>Brak zapisanych zmian</strong><p>Aktywność panelu będzie pojawiać się tutaj.</p></div>}
              </section>
            </>
          )}
        </main>
      )}
    </div>
  );
}

export default AdminPage;
