export type ProjectType = "Strona internetowa" | "Bot Discord" | "Skrypt do gry";
export type AccountRole = "owner" | "admin" | "team" | "support";

export type AdminUser = {
  id: string;
  username: string;
  displayName: string;
  role: AccountRole;
  avatarUrl: string | null;
  isActive: boolean;
  createdAt: string;
};

export type ProjectAuthor = {
  id: string;
  displayName: string;
  avatarUrl: string | null;
};

export type Project = {
  id: string;
  name: string;
  description: string;
  type: ProjectType;
  images: string[];
  imageAltTexts: string[];
  isFeatured: boolean;
  authorId: string;
  createdAt: string;
};

export type ProjectView = Project & { author: ProjectAuthor };

export type SiteContent = {
  hero: {
    tag: string;
    title: string;
    highlight: string;
    description: string;
    button: string;
  };
  services: {
    tag: string;
    title: string;
    description: string;
    cards: { title: string; description: string }[];
  };
  faq: { question: string; answer: string }[];
  contact: {
    tag: string;
    title: string;
    description: string;
    discordUrl: string;
    email: string;
  };
};

export type SupportTicketStatus = "open" | "in_progress" | "resolved";

export type SupportTicketAttachment = {
  filename: string;
  originalName: string;
  contentType: "image/png" | "image/jpeg" | "image/webp";
};

export type SupportTicket = {
  id: string;
  email: string;
  discordName: string;
  problem: string;
  attachments: SupportTicketAttachment[];
  status: SupportTicketStatus;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
};

export type AuditLogEntry = {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: string;
};

export type AnalyticsSummary = {
  pageViews: number;
  projectViews: number;
  contactClicks: number;
  daily: { date: string; pageViews: number; projectViews: number; contactClicks: number }[];
  topProjects: { projectId: string; projectName: string; views: number }[];
};
