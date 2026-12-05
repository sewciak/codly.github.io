import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GridFSBucket, MongoClient, type Db } from "mongodb";
import type {
  AdminUser,
  AnalyticsSummary,
  AuditLogEntry,
  Project,
  ProjectType,
  ProjectView,
  SiteContent,
  SupportTicket,
  SupportTicketAttachment,
  SupportTicketStatus,
} from "./src/types";
import { defaultSiteContent } from "./src/siteContent";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, "dist");
const DATA_DIR = path.join(ROOT, "data");
const PROJECTS_FILE = path.join(DATA_DIR, "projects.json");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const SITE_CONTENT_FILE = path.join(DATA_DIR, "site-content.json");
const TICKETS_FILE = path.join(DATA_DIR, "support-tickets.json");
const AUDIT_FILE = path.join(DATA_DIR, "audit-log.json");
const ANALYTICS_FILE = path.join(DATA_DIR, "analytics.json");
const UPLOADS_DIR = path.join(ROOT, "uploads");
const SUPPORT_UPLOADS_DIR = path.join(ROOT, "private", "support-uploads");
const MAX_BODY_BYTES = 16 * 1024;
const MAX_ADMIN_BODY_BYTES = 30 * 1024 * 1024;
const MAX_TICKET_BODY_BYTES = 18 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_PROJECT_IMAGES = 5;
const MAX_TICKET_IMAGES = 3;
const MAX_MESSAGES = 10;
const MAX_MESSAGE_LENGTH = 1200;
const RATE_LIMIT = 15;
const RATE_WINDOW_MS = 60_000;
const clients = new Map<string, { count: number; resetAt: number }>();
const ticketClients = new Map<string, { count: number; resetAt: number }>();
const analyticsClients = new Map<string, { count: number; resetAt: number }>();
const adminSessions = new Map<string, { expiresAt: number; userId: string }>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
const LOGIN_ATTEMPT_LIMIT = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const OWNER_ID = "owner";

type Contributor = {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  role: Exclude<AdminUser["role"], "owner">;
  avatarUrl: string | null;
  isActive: boolean;
  createdAt: string;
};

type UserStore = {
  contributors: Contributor[];
  ownerProfile: { displayName: string; avatarUrl: string | null };
  ownerPasswordHash: string | null;
};

type UserStoreDocument = UserStore & { _id: string };
type ProjectStoreDocument = { _id: string; projects: Project[] };
type SiteContentStoreDocument = { _id: string; content: SiteContent };
type TicketStoreDocument = { _id: string; tickets: SupportTicket[] };
type AuditStoreDocument = { _id: string; entries: AuditLogEntry[] };
type AnalyticsDay = {
  date: string;
  pageViews: number;
  contactClicks: number;
  projectViews: Record<string, number>;
};
type AnalyticsStoreDocument = { _id: string; days: AnalyticsDay[] };

let mongoDb: Db | null = null;
let gridFsBucket: GridFSBucket | null = null;
let supportGridFsBucket: GridFSBucket | null = null;

function loadLocalEnvironment() {
  const envPath = path.join(ROOT, ".env");
  if (!existsSync(envPath)) return;

  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith("#")) continue;

    const separator = line.indexOf("=");
    if (separator < 1) throw new Error(`Invalid .env entry on line ${index + 1}`);

    const name = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`Invalid .env variable name on line ${index + 1}`);
    }

    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (typeof process.env[name] === "undefined") process.env[name] = value;
  }
}

loadLocalEnvironment();

class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function sendJson(response: ServerResponse, statusCode: number, data: unknown) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(data));
}

async function readJsonBody(request: IncomingMessage, maxBodyBytes = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let byteCount = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteCount += buffer.length;
    if (byteCount > maxBodyBytes) throw new HttpError(413, "Wiadomość jest za duża.");
    chunks.push(buffer);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "Nieprawidłowe dane żądania.");
  }
}

function isRateLimited(clientAddress: string) {
  const now = Date.now();
  const record = clients.get(clientAddress);

  if (!record || record.resetAt <= now) {
    clients.set(clientAddress, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  if (record.count >= RATE_LIMIT) return true;

  record.count += 1;
  return false;
}

function isFileMissing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readJsonFile(filePath: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    if (isFileMissing(error)) return null;
    throw error;
  }
}

async function writeJsonAtomically(filePath: string, value: unknown) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryFile = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temporaryFile, JSON.stringify(value, null, 2), "utf8");
  await rename(temporaryFile, filePath);
}

function parseProjects(storedProjects: unknown): Project[] {
  if (!Array.isArray(storedProjects)) throw new Error("Plik projektów ma nieprawidłowy format.");
  return storedProjects.map((value): Project => {
    if (typeof value !== "object" || value === null) {
      throw new Error("Wpis projektu ma nieprawidłowy format.");
    }

    const project = value as Record<string, unknown>;
    const authorId = typeof project.authorId === "string" ? project.authorId : OWNER_ID;
    const storedImages = Array.isArray(project.images)
      ? project.images
      : typeof project.imageUrl === "string"
        ? [project.imageUrl]
        : null;
    if (!storedImages) throw new Error("Projekt nie ma zapisanych zdjęć.");
    const images = storedImages.filter((image): image is string => typeof image === "string");
    if (
      images.length !== storedImages.length ||
      images.length === 0 ||
      images.some((image) => !/^\/uploads\/[0-9a-f-]{36}\.(png|jpg|webp)$/.test(image)) ||
      typeof project.id !== "string" ||
      typeof project.name !== "string" ||
      typeof project.description !== "string" ||
      typeof project.type !== "string" ||
      !["Strona internetowa", "Bot Discord", "Skrypt do gry"].includes(project.type) ||
      !authorId ||
      typeof project.createdAt !== "string"
    ) {
      throw new Error("Wpis projektu ma nieprawidłowy format.");
    }

    const storedAltTexts = project.imageAltTexts;
    const imageAltTexts = storedAltTexts === undefined
      ? images.map((_, index) => `${project.name} - zdjęcie ${index + 1}`)
      : Array.isArray(storedAltTexts)
        ? storedAltTexts.filter((alt): alt is string => typeof alt === "string")
        : null;
    if (
      !imageAltTexts ||
      imageAltTexts.length !== images.length ||
      (Array.isArray(storedAltTexts) && imageAltTexts.length !== storedAltTexts.length) ||
      (project.isFeatured !== undefined && typeof project.isFeatured !== "boolean")
    ) {
      throw new Error("Dane zdjęć projektu mają nieprawidłowy format.");
    }

    return {
      id: project.id,
      name: project.name,
      description: project.description,
      type: project.type as ProjectType,
      images,
      imageAltTexts,
      isFeatured: project.isFeatured === true,
      authorId,
      createdAt: project.createdAt,
    };
  });
}

async function readProjectsFromFile(): Promise<Project[]> {
  try {
    const contents = await readFile(PROJECTS_FILE, "utf8");
    return parseProjects(JSON.parse(contents) as unknown);
  } catch (error) {
    if (isFileMissing(error)) return [];
    throw error;
  }
}

function getGridFsBucket() {
  if (!gridFsBucket) throw new Error("MongoDB image storage has not been initialized.");
  return gridFsBucket;
}

async function readProjects(): Promise<Project[]> {
  if (!mongoDb) return readProjectsFromFile();
  const document = await mongoDb.collection<ProjectStoreDocument>("project_store").findOne({ _id: "main" });
  return parseProjects(document?.projects ?? []);
}

async function writeProjects(projects: Project[]) {
  if (mongoDb) {
    await mongoDb.collection<ProjectStoreDocument>("project_store").updateOne(
      { _id: "main" },
      { $set: { projects }, $setOnInsert: { _id: "main" } },
      { upsert: true },
    );
    return;
  }

  await mkdir(DATA_DIR, { recursive: true });
  const temporaryFile = `${PROJECTS_FILE}.${randomUUID()}.tmp`;
  await writeFile(temporaryFile, JSON.stringify(projects, null, 2), "utf8");
  await rename(temporaryFile, PROJECTS_FILE);
}

let projectUpdateQueue: Promise<void> = Promise.resolve();

function updateProjects<T>(update: (projects: Project[]) => Promise<T> | T): Promise<T> {
  const result = projectUpdateQueue.then(async () => {
    const projects = await readProjects();
    const value = await update(projects);
    await writeProjects(projects);
    return value;
  });
  projectUpdateQueue = result.then(() => undefined, () => undefined);
  return result;
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseSiteContent(value: unknown): SiteContent {
  const root = objectRecord(value);
  if (!root) throw new Error("Treść strony ma nieprawidłowy format.");

  const parseText = (record: Record<string, unknown>, key: string, fallback: string, maxLength: number) => {
    const raw = record[key] === undefined ? fallback : record[key];
    if (typeof raw !== "string" || raw.trim().length === 0 || raw.length > maxLength) {
      throw new Error(`Pole "${key}" ma nieprawidłową wartość.`);
    }
    return raw.trim();
  };
  const parseOptionalText = (record: Record<string, unknown>, key: string, fallback: string, maxLength: number) => {
    const raw = record[key] === undefined ? fallback : record[key];
    if (typeof raw !== "string" || raw.length > maxLength) {
      throw new Error(`Pole "${key}" ma nieprawidłową wartość.`);
    }
    return raw.trim();
  };
  const hero = objectRecord(root.hero);
  const services = objectRecord(root.services);
  const contact = objectRecord(root.contact);
  if (!hero || !services || !contact) throw new Error("Sekcje strony mają nieprawidłowy format.");

  const cardsValue = services.cards === undefined ? defaultSiteContent.services.cards : services.cards;
  if (!Array.isArray(cardsValue) || cardsValue.length !== defaultSiteContent.services.cards.length) {
    throw new Error("Lista usług musi zawierać trzy pozycje.");
  }
  const cards = cardsValue.map((value, index) => {
    const card = objectRecord(value);
    if (!card) throw new Error("Dane usługi są nieprawidłowe.");
    return {
      title: parseText(card, "title", defaultSiteContent.services.cards[index].title, 60),
      description: parseText(card, "description", defaultSiteContent.services.cards[index].description, 240),
    };
  });

  const faqValue = root.faq === undefined ? defaultSiteContent.faq : root.faq;
  if (!Array.isArray(faqValue) || faqValue.length !== defaultSiteContent.faq.length) {
    throw new Error("Lista FAQ musi zawierać cztery pozycje.");
  }
  const faq = faqValue.map((value, index) => {
    const entry = objectRecord(value);
    if (!entry) throw new Error("Dane FAQ są nieprawidłowe.");
    return {
      question: parseText(entry, "question", defaultSiteContent.faq[index].question, 120),
      answer: parseText(entry, "answer", defaultSiteContent.faq[index].answer, 500),
    };
  });

  const discordUrl = parseText(contact, "discordUrl", defaultSiteContent.contact.discordUrl, 300);
  let parsedDiscordUrl: URL;
  try {
    parsedDiscordUrl = new URL(discordUrl);
  } catch {
    throw new Error("Link Discord musi być prawidłowym adresem HTTPS.");
  }
  if (
    parsedDiscordUrl.protocol !== "https:" ||
    (parsedDiscordUrl.hostname !== "discord.gg" && parsedDiscordUrl.hostname !== "discord.com")
  ) {
    throw new Error("Link Discord musi prowadzić do discord.gg lub discord.com.");
  }
  const email = parseOptionalText(contact, "email", defaultSiteContent.contact.email, 254);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Podaj prawidłowy adres e-mail.");
  }

  return {
    hero: {
      tag: parseText(hero, "tag", defaultSiteContent.hero.tag, 100),
      title: parseText(hero, "title", defaultSiteContent.hero.title, 100),
      highlight: parseText(hero, "highlight", defaultSiteContent.hero.highlight, 60),
      description: parseText(hero, "description", defaultSiteContent.hero.description, 400),
      button: parseText(hero, "button", defaultSiteContent.hero.button, 60),
    },
    services: {
      tag: parseText(services, "tag", defaultSiteContent.services.tag, 100),
      title: parseText(services, "title", defaultSiteContent.services.title, 100),
      description: parseText(services, "description", defaultSiteContent.services.description, 400),
      cards,
    },
    faq,
    contact: {
      tag: parseText(contact, "tag", defaultSiteContent.contact.tag, 100),
      title: parseText(contact, "title", defaultSiteContent.contact.title, 120),
      description: parseText(contact, "description", defaultSiteContent.contact.description, 400),
      discordUrl: parsedDiscordUrl.toString(),
      email,
    },
  };
}

async function readSiteContent(): Promise<SiteContent> {
  if (mongoDb) {
    const document = await mongoDb.collection<SiteContentStoreDocument>("site_content").findOne({ _id: "main" });
    return document ? parseSiteContent(document.content) : defaultSiteContent;
  }
  const value = await readJsonFile(SITE_CONTENT_FILE);
  return value === null ? defaultSiteContent : parseSiteContent(value);
}

async function writeSiteContent(content: SiteContent) {
  if (mongoDb) {
    await mongoDb.collection<SiteContentStoreDocument>("site_content").updateOne(
      { _id: "main" },
      { $set: { content }, $setOnInsert: { _id: "main" } },
      { upsert: true },
    );
    return;
  }
  await writeJsonAtomically(SITE_CONTENT_FILE, content);
}

let siteContentUpdateQueue: Promise<void> = Promise.resolve();

function updateSiteContent(content: SiteContent) {
  const result = siteContentUpdateQueue.then(() => writeSiteContent(content));
  siteContentUpdateQueue = result.then(() => undefined, () => undefined);
  return result;
}

function parseSupportTickets(value: unknown): SupportTicket[] {
  if (!Array.isArray(value)) throw new Error("Lista zgłoszeń ma nieprawidłowy format.");
  return value.map((entry): SupportTicket => {
    const ticket = objectRecord(entry);
    if (!ticket || !Array.isArray(ticket.attachments)) throw new Error("Zgłoszenie ma nieprawidłowy format.");
    const attachments = ticket.attachments.map((entry): SupportTicketAttachment => {
      const attachment = objectRecord(entry);
      if (
        !attachment ||
        typeof attachment.filename !== "string" ||
        !/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(attachment.filename) ||
        typeof attachment.originalName !== "string" ||
        typeof attachment.contentType !== "string" ||
        !["image/png", "image/jpeg", "image/webp"].includes(attachment.contentType)
      ) {
        throw new Error("Załącznik zgłoszenia ma nieprawidłowy format.");
      }
      return {
        filename: attachment.filename,
        originalName: attachment.originalName,
        contentType: attachment.contentType as SupportTicketAttachment["contentType"],
      };
    });
    if (
      typeof ticket.id !== "string" ||
      typeof ticket.email !== "string" ||
      typeof ticket.discordName !== "string" ||
      typeof ticket.problem !== "string" ||
      (ticket.status !== "open" && ticket.status !== "in_progress" && ticket.status !== "resolved") ||
      typeof ticket.createdAt !== "string" ||
      typeof ticket.updatedAt !== "string" ||
      (ticket.updatedBy !== null && typeof ticket.updatedBy !== "string")
    ) {
      throw new Error("Zgłoszenie ma nieprawidłowy format.");
    }
    return {
      id: ticket.id,
      email: ticket.email,
      discordName: ticket.discordName,
      problem: ticket.problem,
      attachments,
      status: ticket.status,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      updatedBy: ticket.updatedBy,
    };
  });
}

async function readSupportTickets(): Promise<SupportTicket[]> {
  if (mongoDb) {
    const document = await mongoDb.collection<TicketStoreDocument>("support_tickets").findOne({ _id: "main" });
    return parseSupportTickets(document?.tickets ?? []);
  }
  return parseSupportTickets(await readJsonFile(TICKETS_FILE) ?? []);
}

async function writeSupportTickets(tickets: SupportTicket[]) {
  if (mongoDb) {
    await mongoDb.collection<TicketStoreDocument>("support_tickets").updateOne(
      { _id: "main" },
      { $set: { tickets }, $setOnInsert: { _id: "main" } },
      { upsert: true },
    );
    return;
  }
  await writeJsonAtomically(TICKETS_FILE, tickets);
}

let ticketUpdateQueue: Promise<void> = Promise.resolve();

function updateSupportTickets<T>(update: (tickets: SupportTicket[]) => T): Promise<T> {
  const result = ticketUpdateQueue.then(async () => {
    const tickets = await readSupportTickets();
    const value = update(tickets);
    await writeSupportTickets(tickets);
    return value;
  });
  ticketUpdateQueue = result.then(() => undefined, () => undefined);
  return result;
}

function parseAuditEntries(value: unknown): AuditLogEntry[] {
  if (!Array.isArray(value)) throw new Error("Dziennik zdarzeń ma nieprawidłowy format.");
  return value.map((entry): AuditLogEntry => {
    const record = objectRecord(entry);
    if (
      !record ||
      typeof record.id !== "string" ||
      typeof record.actorId !== "string" ||
      typeof record.actorName !== "string" ||
      typeof record.action !== "string" ||
      typeof record.entityType !== "string" ||
      typeof record.entityId !== "string" ||
      typeof record.summary !== "string" ||
      typeof record.createdAt !== "string"
    ) {
      throw new Error("Wpis dziennika zdarzeń ma nieprawidłowy format.");
    }
    return {
      id: record.id,
      actorId: record.actorId,
      actorName: record.actorName,
      action: record.action,
      entityType: record.entityType,
      entityId: record.entityId,
      summary: record.summary,
      createdAt: record.createdAt,
    };
  });
}

async function readAuditEntries(): Promise<AuditLogEntry[]> {
  if (mongoDb) {
    const document = await mongoDb.collection<AuditStoreDocument>("audit_log").findOne({ _id: "main" });
    return parseAuditEntries(document?.entries ?? []);
  }
  return parseAuditEntries(await readJsonFile(AUDIT_FILE) ?? []);
}

let auditUpdateQueue: Promise<void> = Promise.resolve();

function appendAuditEntry(entry: AuditLogEntry) {
  const result = auditUpdateQueue.then(async () => {
    const entries = await readAuditEntries();
    entries.unshift(entry);
    entries.length = Math.min(entries.length, 1000);
    if (mongoDb) {
      await mongoDb.collection<AuditStoreDocument>("audit_log").updateOne(
        { _id: "main" },
        { $set: { entries }, $setOnInsert: { _id: "main" } },
        { upsert: true },
      );
    } else {
      await writeJsonAtomically(AUDIT_FILE, entries);
    }
  });
  auditUpdateQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function recordAudit(
  user: AdminUser,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
) {
  await appendAuditEntry({
    id: randomUUID(),
    actorId: user.id,
    actorName: user.displayName,
    action,
    entityType,
    entityId,
    summary,
    createdAt: new Date().toISOString(),
  });
}

function parseAnalyticsDays(value: unknown): AnalyticsDay[] {
  if (!Array.isArray(value)) throw new Error("Statystyki mają nieprawidłowy format.");
  return value.map((entry): AnalyticsDay => {
    const record = objectRecord(entry);
    const projectViews = record && objectRecord(record.projectViews);
    if (
      !record ||
      typeof record.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(record.date) ||
      !Number.isInteger(record.pageViews) ||
      (record.pageViews as number) < 0 ||
      !Number.isInteger(record.contactClicks) ||
      (record.contactClicks as number) < 0 ||
      !projectViews ||
      Object.values(projectViews).some((count) => !Number.isInteger(count) || (count as number) < 0)
    ) {
      throw new Error("Statystyki mają nieprawidłowy format.");
    }
    return {
      date: record.date,
      pageViews: record.pageViews as number,
      contactClicks: record.contactClicks as number,
      projectViews: projectViews as Record<string, number>,
    };
  });
}

async function readAnalyticsDays(): Promise<AnalyticsDay[]> {
  if (mongoDb) {
    const document = await mongoDb.collection<AnalyticsStoreDocument>("analytics").findOne({ _id: "main" });
    return parseAnalyticsDays(document?.days ?? []);
  }
  return parseAnalyticsDays(await readJsonFile(ANALYTICS_FILE) ?? []);
}

let analyticsUpdateQueue: Promise<void> = Promise.resolve();

function recordAnalyticsEvent(event: "page_view" | "contact_click" | "project_view", projectId?: string) {
  const result = analyticsUpdateQueue.then(async () => {
    const today = new Date().toISOString().slice(0, 10);
    const days = await readAnalyticsDays();
    let day = days.find((entry) => entry.date === today);
    if (!day) {
      day = { date: today, pageViews: 0, contactClicks: 0, projectViews: {} };
      days.push(day);
    }
    if (event === "page_view") day.pageViews += 1;
    else if (event === "contact_click") day.contactClicks += 1;
    else if (projectId) day.projectViews[projectId] = (day.projectViews[projectId] || 0) + 1;
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const retainedDays = days.filter((entry) => entry.date >= cutoff);
    if (mongoDb) {
      await mongoDb.collection<AnalyticsStoreDocument>("analytics").updateOne(
        { _id: "main" },
        { $set: { days: retainedDays }, $setOnInsert: { _id: "main" } },
        { upsert: true },
      );
    } else {
      await writeJsonAtomically(ANALYTICS_FILE, retainedDays);
    }
  });
  analyticsUpdateQueue = result.then(() => undefined, () => undefined);
  return result;
}

function consumeRateLimit(
  records: Map<string, { count: number; resetAt: number }>,
  address: string,
  limit: number,
  windowMs: number,
) {
  const now = Date.now();
  const record = records.get(address);
  if (!record || record.resetAt <= now) {
    records.set(address, { count: 1, resetAt: now + windowMs });
    return false;
  }
  if (record.count >= limit) return true;
  record.count += 1;
  return false;
}

function decodeSupportAttachments(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_TICKET_IMAGES) {
    throw new HttpError(400, `Możesz dodać maksymalnie ${MAX_TICKET_IMAGES} zdjęcia.`);
  }
  return value.map((entry) => {
    const attachment = objectRecord(entry);
    if (!attachment || typeof attachment.name !== "string" || attachment.name.length > 200) {
      throw new HttpError(400, "Dane zdjęcia zgłoszenia są nieprawidłowe.");
    }
    const decoded = decodeProjectImage(attachment.data);
    const originalName = attachment.name
      .split(/[\\/]/)
      .pop()
      ?.replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, 120);
    if (!originalName) throw new HttpError(400, "Nazwa zdjęcia jest nieprawidłowa.");
    const contentType: SupportTicketAttachment["contentType"] = decoded.extension === "jpg"
      ? "image/jpeg"
      : decoded.extension === "png"
        ? "image/png"
        : "image/webp";
    return { ...decoded, originalName, contentType } as const;
  });
}

async function removeSupportAttachments(attachments: SupportTicketAttachment[]) {
  for (const attachment of attachments) {
    if (supportGridFsBucket) {
      const files = await supportGridFsBucket.find({ filename: attachment.filename }).toArray();
      for (const file of files) await supportGridFsBucket.delete(file._id);
      continue;
    }
    try {
      await unlink(path.join(SUPPORT_UPLOADS_DIR, attachment.filename));
    } catch (error) {
      if (!isFileMissing(error)) throw error;
    }
  }
}

async function saveSupportAttachments(
  uploads: ReturnType<typeof decodeSupportAttachments>,
): Promise<SupportTicketAttachment[]> {
  const saved: SupportTicketAttachment[] = [];
  try {
    for (const upload of uploads) {
      const filename = `${randomUUID()}.${upload.extension}`;
      const metadata: SupportTicketAttachment = {
        filename,
        originalName: upload.originalName,
        contentType: upload.contentType,
      };
      saved.push(metadata);
      if (supportGridFsBucket) {
        await pipeline(
          Readable.from([upload.bytes]),
          supportGridFsBucket.openUploadStream(filename, {
            metadata: { contentType: upload.contentType },
          }),
        );
      } else {
        await mkdir(SUPPORT_UPLOADS_DIR, { recursive: true });
        await writeFile(path.join(SUPPORT_UPLOADS_DIR, filename), upload.bytes, { flag: "wx" });
      }
    }
    return saved;
  } catch (error) {
    await removeSupportAttachments(saved);
    throw error;
  }
}

async function handleCreateSupportTicket(request: IncomingMessage, response: ServerResponse) {
  const address = request.socket.remoteAddress || "unknown";
  if (consumeRateLimit(ticketClients, address, 4, 60 * 60 * 1000)) {
    throw new HttpError(429, "Wysłano już kilka zgłoszeń. Spróbuj ponownie później.");
  }
  const payload = objectRecord(await readJsonBody(request, MAX_TICKET_BODY_BYTES));
  if (!payload) throw new HttpError(400, "Uzupełnij dane zgłoszenia.");
  const email = typeof payload.email === "string" ? payload.email.trim() : "";
  const discordName = typeof payload.discordName === "string" ? payload.discordName.trim() : "";
  const problem = typeof payload.problem === "string" ? payload.problem.trim() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "Podaj prawidłowy adres e-mail.");
  }
  if (discordName.length < 2 || discordName.length > 80) {
    throw new HttpError(400, "Nick Discord musi mieć od 2 do 80 znaków.");
  }
  if (problem.length < 10 || problem.length > 3000) {
    throw new HttpError(400, "Opis problemu musi mieć od 10 do 3000 znaków.");
  }
  const decodedAttachments = decodeSupportAttachments(payload.attachments);
  const attachments = await saveSupportAttachments(decodedAttachments);
  const now = new Date().toISOString();
  const ticket: SupportTicket = {
    id: randomUUID(),
    email,
    discordName,
    problem,
    attachments,
    status: "open",
    createdAt: now,
    updatedAt: now,
    updatedBy: null,
  };
  try {
    await updateSupportTickets((tickets) => tickets.unshift(ticket));
  } catch (error) {
    await removeSupportAttachments(attachments);
    throw error;
  }
  sendJson(response, 201, { submitted: true, ticketId: ticket.id });
}

function ticketView(ticket: SupportTicket) {
  return {
    ...ticket,
    attachments: ticket.attachments.map((attachment) => ({
      ...attachment,
      url: `/api/admin/tickets/${ticket.id}/attachments/${attachment.filename}`,
    })),
  };
}

async function handleUpdateSupportTicket(
  request: IncomingMessage,
  response: ServerResponse,
  ticketId: string,
  user: AdminUser,
) {
  const payload = objectRecord(await readJsonBody(request));
  const status = payload?.status;
  if (status !== "open" && status !== "in_progress" && status !== "resolved") {
    throw new HttpError(400, "Wybierz prawidłowy status zgłoszenia.");
  }
  const ticket = await updateSupportTickets((tickets) => {
    const current = tickets.find((entry) => entry.id === ticketId);
    if (!current) throw new HttpError(404, "Nie znaleziono zgłoszenia.");
    current.status = status as SupportTicketStatus;
    current.updatedAt = new Date().toISOString();
    current.updatedBy = user.id;
    return current;
  });
  await recordAudit(user, "ticket.status", "ticket", ticket.id, `Zmieniono status zgłoszenia na ${ticket.status}.`);
  sendJson(response, 200, { ticket: ticketView(ticket) });
}

async function handleListSupportTickets(response: ServerResponse) {
  const tickets = await readSupportTickets();
  tickets.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  sendJson(response, 200, { tickets: tickets.map(ticketView) });
}

async function serveSupportAttachment(filename: string, response: ServerResponse) {
  if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(filename)) {
    sendJson(response, 404, { error: "Nie znaleziono pliku." });
    return;
  }
  const setHeaders = (contentType: string) => {
    response.writeHead(200, {
      "Content-Type": contentType,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
  };
  if (supportGridFsBucket) {
    const file = await supportGridFsBucket.find({ filename }).sort({ uploadDate: -1 }).limit(1).next();
    if (!file) {
      sendJson(response, 404, { error: "Nie znaleziono pliku." });
      return;
    }
    setHeaders(typeof file.metadata?.contentType === "string" ? file.metadata.contentType : "application/octet-stream");
    await pipeline(supportGridFsBucket.openDownloadStream(file._id), response);
    return;
  }
  try {
    const file = await readFile(path.join(SUPPORT_UPLOADS_DIR, filename));
    setHeaders(filename.endsWith(".png") ? "image/png" : filename.endsWith(".webp") ? "image/webp" : "image/jpeg");
    response.end(file);
  } catch (error) {
    if (isFileMissing(error)) {
      sendJson(response, 404, { error: "Nie znaleziono pliku." });
      return;
    }
    throw error;
  }
}

async function handleAnalyticsEvent(request: IncomingMessage, response: ServerResponse) {
  const address = request.socket.remoteAddress || "unknown";
  if (consumeRateLimit(analyticsClients, address, 60, 60_000)) {
    throw new HttpError(429, "Zbyt wiele zdarzeń.");
  }
  const payload = objectRecord(await readJsonBody(request));
  const event = payload?.event;
  if (event === "page_view" || event === "contact_click") {
    await recordAnalyticsEvent(event);
  } else if (event === "project_view" && typeof payload?.projectId === "string") {
    if (!(await readProjects()).some((project) => project.id === payload.projectId)) {
      throw new HttpError(404, "Nie znaleziono projektu.");
    }
    await recordAnalyticsEvent(event, payload.projectId);
  } else {
    throw new HttpError(400, "Nieprawidłowy typ zdarzenia.");
  }
  sendJson(response, 202, { accepted: true });
}

async function getAnalyticsSummary(): Promise<AnalyticsSummary> {
  const days = await readAnalyticsDays();
  const projects = await readProjects();
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - 29);
  const startDate = start.toISOString().slice(0, 10);
  const recentDays = days.filter((day) => day.date >= startDate).sort((a, b) => a.date.localeCompare(b.date));
  const dayMap = new Map(recentDays.map((day) => [day.date, day]));
  const daily: AnalyticsSummary["daily"] = [];
  for (let offset = 0; offset < 30; offset += 1) {
    const date = new Date(start.getTime() + offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const day = dayMap.get(date);
    daily.push({
      date,
      pageViews: day?.pageViews ?? 0,
      projectViews: Object.values(day?.projectViews ?? {}).reduce((total, count) => total + count, 0),
      contactClicks: day?.contactClicks ?? 0,
    });
  }
  const projectTotals = new Map<string, number>();
  for (const day of recentDays) {
    for (const [projectId, count] of Object.entries(day.projectViews)) {
      projectTotals.set(projectId, (projectTotals.get(projectId) || 0) + count);
    }
  }
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const topProjects = [...projectTotals.entries()]
    .map(([projectId, views]) => ({ projectId, projectName: projectNames.get(projectId) || "Usunięty projekt", views }))
    .sort((a, b) => b.views - a.views)
    .slice(0, 5);
  return {
    pageViews: daily.reduce((total, day) => total + day.pageViews, 0),
    projectViews: daily.reduce((total, day) => total + day.projectViews, 0),
    contactClicks: daily.reduce((total, day) => total + day.contactClicks, 0),
    daily,
    topProjects,
  };
}

async function handleUpdateSiteContent(request: IncomingMessage, response: ServerResponse, user: AdminUser) {
  let content: SiteContent;
  try {
    content = parseSiteContent(await readJsonBody(request));
  } catch (error) {
    if (error instanceof Error) throw new HttpError(400, error.message);
    throw error;
  }
  await updateSiteContent(content);
  await recordAudit(user, "site_content.update", "site_content", "main", "Zaktualizowano treści strony i dane kontaktowe.");
  sendJson(response, 200, { content });
}

async function handleListAuditEntries(response: ServerResponse, limit: number) {
  const entries = (await readAuditEntries()).slice(0, limit);
  sendJson(response, 200, { entries });
}

function defaultUserStore(): UserStore {
  return {
    contributors: [],
    ownerProfile: {
      displayName: process.env.ADMIN_DISPLAY_NAME || process.env.ADMIN_USERNAME || "Codly Studio",
      avatarUrl: null,
    },
    ownerPasswordHash: null,
  };
}

function isValidAvatarUrl(value: unknown): value is string | null {
  return value === null || (
    typeof value === "string" &&
    /^\/uploads\/[0-9a-f-]{36}\.(png|jpg|webp)$/.test(value)
  );
}

function parseUserStore(parsed: unknown): UserStore {
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("Plik kont użytkowników ma nieprawidłowy format.");
  }

  const store = parsed as Record<string, unknown>;
  const rawContributors = store.contributors;
  const ownerProfile = store.ownerProfile;
  const ownerPasswordHash = store.ownerPasswordHash ?? null;
  if (
    !Array.isArray(rawContributors) ||
    typeof ownerProfile !== "object" ||
    ownerProfile === null ||
    !("displayName" in ownerProfile) ||
    typeof ownerProfile.displayName !== "string" ||
    !("avatarUrl" in ownerProfile) ||
    !isValidAvatarUrl(ownerProfile.avatarUrl) ||
    (ownerPasswordHash !== null &&
      (typeof ownerPasswordHash !== "string" || !/^[0-9a-f]{32}:[0-9a-f]{128}$/.test(ownerPasswordHash)))
  ) {
    throw new Error("Plik kont użytkowników ma nieprawidłowy format.");
  }

  const contributors = rawContributors.map((value): Contributor => {
    if (typeof value !== "object" || value === null) {
      throw new Error("Dane współpracownika mają nieprawidłowy format.");
    }
    const user = value as Record<string, unknown>;
    const role = user.role === undefined || user.role === "contributor" ? "team" : user.role;
    if (
      typeof user.id !== "string" ||
      typeof user.username !== "string" ||
      !/^[A-Za-z0-9._-]{3,32}$/.test(user.username) ||
      typeof user.displayName !== "string" ||
      typeof user.passwordHash !== "string" ||
      !/^[0-9a-f]{32}:[0-9a-f]{128}$/.test(user.passwordHash) ||
      (role !== "admin" && role !== "team" && role !== "support") ||
      !isValidAvatarUrl(user.avatarUrl) ||
      typeof user.isActive !== "boolean" ||
      typeof user.createdAt !== "string"
    ) {
      throw new Error("Dane współpracownika mają nieprawidłowy format.");
    }
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      passwordHash: user.passwordHash,
      role,
      avatarUrl: user.avatarUrl,
      isActive: user.isActive,
      createdAt: user.createdAt,
    };
  });

  return {
    contributors,
    ownerProfile: {
      displayName: ownerProfile.displayName,
      avatarUrl: ownerProfile.avatarUrl,
    },
    ownerPasswordHash,
  };
}

async function readUserStoreFromFile(): Promise<UserStore> {
  let contents: string;
  try {
    contents = await readFile(USERS_FILE, "utf8");
  } catch (error) {
    if (isFileMissing(error)) return defaultUserStore();
    throw error;
  }

  return parseUserStore(JSON.parse(contents) as unknown);
}

async function readUserStore(): Promise<UserStore> {
  if (!mongoDb) return readUserStoreFromFile();
  const document = await mongoDb.collection<UserStoreDocument>("user_store").findOne({ _id: "main" });
  if (!document) return defaultUserStore();
  return parseUserStore(document);
}

async function writeUserStore(store: UserStore) {
  if (mongoDb) {
    await mongoDb.collection<UserStoreDocument>("user_store").updateOne(
      { _id: "main" },
      { $set: store, $setOnInsert: { _id: "main" } },
      { upsert: true },
    );
    return;
  }

  await mkdir(DATA_DIR, { recursive: true });
  const temporaryFile = `${USERS_FILE}.${randomUUID()}.tmp`;
  await writeFile(temporaryFile, JSON.stringify(store, null, 2), "utf8");
  await rename(temporaryFile, USERS_FILE);
}

let userUpdateQueue: Promise<void> = Promise.resolve();

function updateUserStore<T>(update: (store: UserStore) => Promise<T> | T): Promise<T> {
  const result = userUpdateQueue.then(async () => {
    const store = await readUserStore();
    const value = await update(store);
    await writeUserStore(store);
    return value;
  });
  userUpdateQueue = result.then(() => undefined, () => undefined);
  return result;
}

function toAdminUser(contributor: Contributor): AdminUser {
  return {
    id: contributor.id,
    username: contributor.username,
    displayName: contributor.displayName,
    role: contributor.role,
    avatarUrl: contributor.avatarUrl,
    isActive: contributor.isActive,
    createdAt: contributor.createdAt,
  };
}

function hasAdminPermissions(user: Pick<AdminUser, "role">) {
  return user.role === "owner" || user.role === "admin";
}

function canReviewTickets(user: Pick<AdminUser, "role">) {
  return hasAdminPermissions(user) || user.role === "support";
}

function toOwnerUser(profile: UserStore["ownerProfile"]): AdminUser {
  return {
    id: OWNER_ID,
    username: process.env.ADMIN_USERNAME || "owner",
    displayName: profile.displayName,
    role: "owner",
    avatarUrl: profile.avatarUrl,
    isActive: true,
    createdAt: "",
  };
}

function toProjectView(project: Project, store: UserStore): ProjectView {
  const contributor = store.contributors.find((user) => user.id === project.authorId);
  const author = project.authorId === OWNER_ID
    ? toOwnerUser(store.ownerProfile)
    : contributor
      ? toAdminUser(contributor)
      : null;
  return {
    ...project,
    author: {
      id: author?.id || project.authorId,
      displayName: author?.displayName || "Usunięty współpracownik",
      avatarUrl: author?.avatarUrl || null,
    },
  };
}

function getCookie(request: IncomingMessage, cookieName: string) {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) return undefined;
  const cookie = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`));
  return cookie?.slice(cookieName.length + 1);
}

function getAdminSession(request: IncomingMessage) {
  const token = getCookie(request, "codly_admin_session");
  if (!token) return false;
  const session = adminSessions.get(token);
  if (!session) return false;
  if (session.expiresAt <= Date.now()) {
    adminSessions.delete(token);
    return false;
  }
  return { token, ...session };
}

async function getAuthenticatedUser(request: IncomingMessage): Promise<AdminUser | null> {
  const session = getAdminSession(request);
  if (!session) return null;

  const store = await readUserStore();
  if (session.userId === OWNER_ID) return toOwnerUser(store.ownerProfile);

  const contributor = store.contributors.find((user) => user.id === session.userId && user.isActive);
  if (!contributor) {
    adminSessions.delete(session.token);
    return null;
  }
  return toAdminUser(contributor);
}

function setAdminCookie(response: ServerResponse, token: string, maxAgeSeconds: number) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `codly_admin_session=${token}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${maxAgeSeconds}${secure}`,
  );
}

function isLoginRateLimited(address: string) {
  const now = Date.now();
  const attempts = loginAttempts.get(address);
  if (!attempts || attempts.resetAt <= now) {
    loginAttempts.set(address, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return false;
  }
  if (attempts.count >= LOGIN_ATTEMPT_LIMIT) return true;
  attempts.count += 1;
  return false;
}

function matchesSecret(input: string, expected: string) {
  const inputHash = createHash("sha256").update(input).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(inputHash, expectedHash);
}

function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`;
}

function verifyPassword(password: string, passwordHash: string) {
  const [saltHex, hashHex] = passwordHash.split(":");
  if (!/^[0-9a-f]{32}$/.test(saltHex) || !/^[0-9a-f]{128}$/.test(hashHex)) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

async function handleAdminLogin(request: IncomingMessage, response: ServerResponse) {
  const address = request.socket.remoteAddress || "unknown";
  if (isLoginRateLimited(address)) {
    sendJson(response, 429, { error: "Za dużo prób logowania. Spróbuj ponownie za 15 minut." });
    return;
  }

  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    sendJson(response, 503, { error: "Logowanie administratora nie jest skonfigurowane." });
    return;
  }

  const payload = await readJsonBody(request);
  if (typeof payload !== "object" || payload === null || !("username" in payload) ||
      typeof payload.username !== "string" || !("password" in payload) || typeof payload.password !== "string") {
    sendJson(response, 401, { error: "Login lub hasło są nieprawidłowe." });
    return;
  }

  const store = await readUserStore();
  const login = payload.username.trim();
  let userId: string | null = null;
  const ownerPasswordMatches = store.ownerPasswordHash
    ? verifyPassword(payload.password, store.ownerPasswordHash)
    : matchesSecret(payload.password, password);
  if (matchesSecret(login, username) && ownerPasswordMatches) {
    userId = OWNER_ID;
  } else {
    const contributor = store.contributors.find(
      (user) => user.username.toLowerCase() === login.toLowerCase() && user.isActive,
    );
    if (contributor && verifyPassword(payload.password, contributor.passwordHash)) {
      userId = contributor.id;
    }
  }

  if (!userId) {
    sendJson(response, 401, { error: "Login lub hasło są nieprawidłowe." });
    return;
  }

  loginAttempts.delete(address);
  const token = randomBytes(32).toString("hex");
  adminSessions.set(token, { expiresAt: Date.now() + ADMIN_SESSION_MS, userId });
  setAdminCookie(response, token, ADMIN_SESSION_MS / 1000);
  sendJson(response, 200, { authenticated: true });
}

async function handleChangePassword(
  request: IncomingMessage,
  response: ServerResponse,
  user: AdminUser,
) {
  const session = getAdminSession(request);
  if (!session || session.userId !== user.id) {
    throw new HttpError(401, "Zaloguj się ponownie.");
  }

  const address = request.socket.remoteAddress || "unknown";
  if (isLoginRateLimited(address)) {
    throw new HttpError(429, "Za dużo prób. Spróbuj ponownie za 15 minut.");
  }

  const payload = await readJsonBody(request);
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("currentPassword" in payload) ||
    typeof payload.currentPassword !== "string" ||
    !("newPassword" in payload) ||
    typeof payload.newPassword !== "string"
  ) {
    throw new HttpError(400, "Podaj obecne i nowe hasło.");
  }

  const { currentPassword, newPassword } = payload;
  if (currentPassword.length === 0 || currentPassword.length > 128) {
    throw new HttpError(400, "Obecne hasło jest nieprawidłowe.");
  }
  if (newPassword.length < 12 || newPassword.length > 128 || !/\S/.test(newPassword)) {
    throw new HttpError(400, "Nowe hasło musi mieć od 12 do 128 znaków i nie może składać się wyłącznie ze spacji.");
  }
  if (newPassword === currentPassword) {
    throw new HttpError(400, "Nowe hasło musi różnić się od obecnego.");
  }

  await updateUserStore((store) => {
    if (user.role === "owner") {
      const currentPasswordMatches = store.ownerPasswordHash
        ? verifyPassword(currentPassword, store.ownerPasswordHash)
        : matchesSecret(currentPassword, process.env.ADMIN_PASSWORD || "");
      if (!currentPasswordMatches) throw new HttpError(401, "Obecne hasło jest nieprawidłowe.");
      store.ownerPasswordHash = hashPassword(newPassword);
      return;
    }

    const contributor = store.contributors.find((item) => item.id === user.id && item.isActive);
    if (!contributor) throw new HttpError(401, "Konto jest wyłączone. Zaloguj się ponownie.");
    if (!verifyPassword(currentPassword, contributor.passwordHash)) {
      throw new HttpError(401, "Obecne hasło jest nieprawidłowe.");
    }
    contributor.passwordHash = hashPassword(newPassword);
  });

  loginAttempts.delete(address);
  for (const [token, activeSession] of adminSessions) {
    if (activeSession.userId === user.id && token !== session.token) adminSessions.delete(token);
  }
  sendJson(response, 200, { changed: true });
}

function decodeProjectImage(imageDataUrl: unknown) {
  if (typeof imageDataUrl !== "string") throw new HttpError(400, "Dodaj prawidłowe zdjęcia projektu.");
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(imageDataUrl);
  if (!match) throw new HttpError(400, "Zdjęcie musi być w formacie PNG, JPG lub WebP.");

  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length > MAX_IMAGE_BYTES) throw new HttpError(413, "Zdjęcie może mieć maksymalnie 4 MB.");

  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { bytes, extension: "png" };
  }
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return { bytes, extension: "jpg" };
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { bytes, extension: "webp" };
  }
  throw new HttpError(400, "Nie udało się rozpoznać formatu zdjęcia.");
}

function decodeProjectImages(value: unknown, required: boolean) {
  if (!Array.isArray(value)) {
    if (required) throw new HttpError(400, "Dodaj co najmniej jedno zdjęcie projektu.");
    return [];
  }
  if (required && value.length === 0) throw new HttpError(400, "Dodaj co najmniej jedno zdjęcie projektu.");
  if (value.length > MAX_PROJECT_IMAGES) {
    throw new HttpError(400, `Możesz dodać maksymalnie ${MAX_PROJECT_IMAGES} zdjęć.`);
  }
  return value.map(decodeProjectImage);
}

type ProjectImageOrderItem = { kind: "existing"; url: string } | { kind: "new"; index: number };

function parseImageAltTexts(payload: unknown, imageCount: number, projectName: string) {
  const candidate = typeof payload === "object" && payload !== null && "imageAltTexts" in payload
    ? payload.imageAltTexts
    : undefined;
  if (candidate === undefined) {
    return Array.from({ length: imageCount }, (_, index) => `${projectName} - zdjęcie ${index + 1}`);
  }
  if (!Array.isArray(candidate) || candidate.length !== imageCount) {
    throw new HttpError(400, "Dodaj opis alternatywny do każdego zdjęcia.");
  }
  return candidate.map((value, index) => {
    if (typeof value !== "string" || value.length > 160) {
      throw new HttpError(400, "Opis zdjęcia może mieć maksymalnie 160 znaków.");
    }
    return value.trim() || `${projectName} - zdjęcie ${index + 1}`;
  });
}

function parseImageOrder(payload: unknown, existingUrls: string[], newImageCount: number) {
  const candidate = typeof payload === "object" && payload !== null && "imageOrder" in payload
    ? payload.imageOrder
    : undefined;
  if (candidate === undefined) {
    return [
      ...existingUrls.map((url): ProjectImageOrderItem => ({ kind: "existing", url })),
      ...Array.from({ length: newImageCount }, (_, index): ProjectImageOrderItem => ({ kind: "new", index })),
    ];
  }
  if (!Array.isArray(candidate) || candidate.length !== existingUrls.length + newImageCount) {
    throw new HttpError(400, "Kolejność zdjęć projektu jest nieprawidłowa.");
  }

  const seenExisting = new Set<string>();
  const seenNew = new Set<number>();
  const order = candidate.map((value): ProjectImageOrderItem => {
    if (typeof value !== "object" || value === null || !("kind" in value)) {
      throw new HttpError(400, "Kolejność zdjęć projektu jest nieprawidłowa.");
    }
    if (value.kind === "existing" && "url" in value && typeof value.url === "string") {
      if (!existingUrls.includes(value.url) || seenExisting.has(value.url)) {
        throw new HttpError(400, "Lista zdjęć projektu zawiera nieprawidłowe pozycje.");
      }
      seenExisting.add(value.url);
      return { kind: "existing", url: value.url };
    }
    if (
      value.kind === "new" &&
      "index" in value &&
      typeof value.index === "number" &&
      Number.isInteger(value.index) &&
      value.index >= 0 &&
      value.index < newImageCount &&
      !seenNew.has(value.index)
    ) {
      seenNew.add(value.index);
      return { kind: "new", index: value.index };
    }
    throw new HttpError(400, "Lista zdjęć projektu zawiera nieprawidłowe pozycje.");
  });
  if (seenExisting.size !== existingUrls.length || seenNew.size !== newImageCount) {
    throw new HttpError(400, "Kolejność zdjęć projektu musi zawierać każde zdjęcie dokładnie raz.");
  }
  return order;
}

async function saveImages(images: ReturnType<typeof decodeProjectImage>[]) {
  const filenames = images.map((image) => `${randomUUID()}.${image.extension}`);
  const writtenFiles: string[] = [];
  try {
    for (const [index, image] of images.entries()) {
      const filename = filenames[index];
      writtenFiles.push(filename);
      if (gridFsBucket) {
        await pipeline(
          Readable.from([image.bytes]),
          getGridFsBucket().openUploadStream(filename, {
            metadata: { contentType: contentTypes[`.${image.extension}`] },
          }),
        );
      } else {
        await mkdir(UPLOADS_DIR, { recursive: true });
        await writeFile(path.join(UPLOADS_DIR, filename), image.bytes, { flag: "wx" });
      }
    }
  } catch (error) {
    await removeUploadedImages(writtenFiles.map((filename) => `/uploads/${filename}`));
    throw error;
  }
  return filenames.map((filename) => `/uploads/${filename}`);
}

async function removeUploadedImages(imageUrls: string[]) {
  for (const imageUrl of imageUrls) {
    const imageName = path.basename(imageUrl);
    if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(imageName)) {
      throw new Error("Stored image path is invalid.");
    }
    if (gridFsBucket) {
      const files = await getGridFsBucket().find({ filename: imageName }).toArray();
      for (const file of files) await getGridFsBucket().delete(file._id);
      continue;
    }
    try {
      await unlink(path.join(UPLOADS_DIR, imageName));
    } catch (error) {
      if (!isFileMissing(error)) throw error;
    }
  }
}

async function migrateLocalUploadsToGridFs() {
  let filenames: string[];
  try {
    filenames = await readdir(UPLOADS_DIR);
  } catch (error) {
    if (isFileMissing(error)) return;
    throw error;
  }

  const bucket = getGridFsBucket();
  for (const filename of filenames) {
    if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(filename)) continue;
    if (await bucket.find({ filename }).limit(1).hasNext()) continue;

    const bytes = await readFile(path.join(UPLOADS_DIR, filename));
    await pipeline(
      Readable.from([bytes]),
      bucket.openUploadStream(filename, {
        metadata: { contentType: contentTypes[path.extname(filename)] },
      }),
    );
  }
}

async function migrateLocalSupportUploadsToGridFs() {
  let filenames: string[];
  try {
    filenames = await readdir(SUPPORT_UPLOADS_DIR);
  } catch (error) {
    if (isFileMissing(error)) return;
    throw error;
  }

  if (!supportGridFsBucket) throw new Error("Support attachment storage is not initialized.");
  for (const filename of filenames) {
    if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(filename)) continue;
    if (await supportGridFsBucket.find({ filename }).limit(1).hasNext()) continue;
    const bytes = await readFile(path.join(SUPPORT_UPLOADS_DIR, filename));
    const extension = path.extname(filename);
    await pipeline(
      Readable.from([bytes]),
      supportGridFsBucket.openUploadStream(filename, {
        metadata: { contentType: contentTypes[extension] },
      }),
    );
  }
}

function isProjectType(value: unknown): value is ProjectType {
  return value === "Strona internetowa" || value === "Bot Discord" || value === "Skrypt do gry";
}

function ensureCanManageProject(user: AdminUser, project: Project) {
  if (!hasAdminPermissions(user) && project.authorId !== user.id) {
    throw new HttpError(403, "Możesz zarządzać tylko swoimi projektami.");
  }
}

function validateProjectIds(value: unknown, minCount: number, maxCount: number) {
  if (!Array.isArray(value) || value.length < minCount || value.length > maxCount) return null;
  const projectIds = value.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/.test(id));
  if (projectIds.length !== value.length || new Set(projectIds).size !== projectIds.length) return null;
  return projectIds;
}

async function handleCreateProject(request: IncomingMessage, response: ServerResponse, user: AdminUser) {
  const payload = await readJsonBody(request, MAX_ADMIN_BODY_BYTES);
  if (typeof payload !== "object" || payload === null) {
    throw new HttpError(400, "Uzupełnij dane projektu.");
  }

  const name = "name" in payload && typeof payload.name === "string" ? payload.name.trim() : "";
  const description =
    "description" in payload && typeof payload.description === "string" ? payload.description.trim() : "";
  const type = "type" in payload ? payload.type : undefined;
  if (name.length < 2 || name.length > 80) throw new HttpError(400, "Nazwa musi mieć od 2 do 80 znaków.");
  if (description.length < 5 || description.length > 600) {
    throw new HttpError(400, "Opis musi mieć od 5 do 600 znaków.");
  }
  if (!isProjectType(type)) {
    throw new HttpError(400, "Wybierz prawidłowy typ projektu.");
  }

  const images = decodeProjectImages("images" in payload ? payload.images : undefined, true);
  const imageAltTexts = parseImageAltTexts(payload, images.length, name);
  const imageUrls = await saveImages(images);
  const project: Project = {
    id: randomUUID(),
    name,
    description,
    type,
    images: imageUrls,
    imageAltTexts,
    isFeatured: false,
    authorId: user.id,
    createdAt: new Date().toISOString(),
  };

  try {
    await updateProjects((projects) => {
      projects.unshift(project);
    });
  } catch (error) {
    await removeUploadedImages(imageUrls);
    throw error;
  }

  await recordAudit(user, "project.create", "project", project.id, `Dodano projekt „${project.name}”.`);
  sendJson(response, 201, { project: toProjectView(project, await readUserStore()) });
}

async function handleUpdateProject(
  request: IncomingMessage,
  response: ServerResponse,
  projectId: string,
  user: AdminUser,
) {
  const payload = await readJsonBody(request, MAX_ADMIN_BODY_BYTES);
  if (typeof payload !== "object" || payload === null) throw new HttpError(400, "Uzupełnij dane projektu.");
  const name = "name" in payload && typeof payload.name === "string" ? payload.name.trim() : "";
  const description =
    "description" in payload && typeof payload.description === "string" ? payload.description.trim() : "";
  const type = "type" in payload ? payload.type : undefined;
  const keepImageUrls = "keepImageUrls" in payload && Array.isArray(payload.keepImageUrls)
    ? payload.keepImageUrls
    : null;
  if (name.length < 2 || name.length > 80) throw new HttpError(400, "Nazwa musi mieć od 2 do 80 znaków.");
  if (description.length < 5 || description.length > 600) {
    throw new HttpError(400, "Opis musi mieć od 5 do 600 znaków.");
  }
  if (!isProjectType(type)) throw new HttpError(400, "Wybierz prawidłowy typ projektu.");
  if (!keepImageUrls || keepImageUrls.some((imageUrl) => typeof imageUrl !== "string")) {
    throw new HttpError(400, "Lista pozostawionych zdjęć jest nieprawidłowa.");
  }

  const newImages = decodeProjectImages("images" in payload ? payload.images : [], false);
  const newImageUrls = await saveImages(newImages);
  let removedImageUrls: string[];
  try {
    removedImageUrls = await updateProjects((projects) => {
      const index = projects.findIndex((project) => project.id === projectId);
      if (index < 0) throw new HttpError(404, "Nie znaleziono projektu.");
      const project = projects[index];
      ensureCanManageProject(user, project);
      const retained = keepImageUrls as string[];
      if (
        retained.length + newImageUrls.length === 0 ||
        retained.length + newImageUrls.length > MAX_PROJECT_IMAGES ||
        retained.some((imageUrl) => !project.images.includes(imageUrl)) ||
        new Set(retained).size !== retained.length
      ) {
        throw new HttpError(400, "Projekt musi mieć od 1 do 5 prawidłowych zdjęć.");
      }

      const imageOrder = parseImageOrder(payload, retained, newImageUrls.length);
      const images = imageOrder.map((item) => item.kind === "existing"
        ? item.url
        : newImageUrls[item.index]);
      const imageAltTexts = parseImageAltTexts(payload, images.length, name);
      const removed = project.images.filter((imageUrl) => !retained.includes(imageUrl));
      projects[index] = { ...project, name, description, type, images, imageAltTexts };
      return removed;
    });
  } catch (error) {
    await removeUploadedImages(newImageUrls);
    throw error;
  }

  await removeUploadedImages(removedImageUrls);
  const store = await readUserStore();
  const updatedProject = (await readProjects()).find((project) => project.id === projectId);
  if (!updatedProject) throw new Error("Updated project was not found.");
  await recordAudit(user, "project.update", "project", updatedProject.id, `Zaktualizowano projekt „${updatedProject.name}”.`);
  sendJson(response, 200, { project: toProjectView(updatedProject, store) });
}

async function handleDeleteProject(projectId: string, response: ServerResponse, user: AdminUser) {
  const imageUrls = await updateProjects((projects) => {
    const index = projects.findIndex((project) => project.id === projectId);
    if (index < 0) throw new HttpError(404, "Nie znaleziono projektu.");
    const [project] = projects.splice(index, 1);
    ensureCanManageProject(user, project);
    return project.images;
  });

  await removeUploadedImages(imageUrls);
  await recordAudit(user, "project.delete", "project", projectId, "Usunięto projekt.");
  sendJson(response, 200, { deleted: true });
}

async function handleReorderProjects(request: IncomingMessage, response: ServerResponse, user: AdminUser) {
  if (!hasAdminPermissions(user)) throw new HttpError(403, "Tylko administrator może zmieniać kolejność projektów.");
  const payload = objectRecord(await readJsonBody(request));
  const projectIds = validateProjectIds(payload?.projectIds, 0, 500);
  if (!projectIds) {
    throw new HttpError(400, "Lista projektów ma nieprawidłowy format.");
  }
  await updateProjects((projects) => {
    if (
      projectIds.length !== projects.length ||
      projectIds.some((id) => !projects.some((project) => project.id === id))
    ) {
      throw new HttpError(409, "Lista projektów zmieniła się. Odśwież panel i spróbuj ponownie.");
    }
    const projectById = new Map(projects.map((project) => [project.id, project]));
    projects.splice(0, projects.length, ...projectIds.map((id) => projectById.get(id)!));
  });
  await recordAudit(user, "project.reorder", "project", "", "Zmieniono kolejność projektów.");
  sendJson(response, 200, { saved: true });
}

async function handleSetFeaturedProject(request: IncomingMessage, response: ServerResponse, user: AdminUser) {
  if (!hasAdminPermissions(user)) throw new HttpError(403, "Tylko administrator może wyróżniać projekty.");
  const payload = objectRecord(await readJsonBody(request));
  const projectId = payload?.projectId;
  if (projectId !== null && (typeof projectId !== "string" || !/^[0-9a-f-]{36}$/.test(projectId))) {
    throw new HttpError(400, "Wybierz prawidłowy projekt.");
  }
  const selectedProjectId = typeof projectId === "string" ? projectId : null;
  const project = await updateProjects((projects) => {
    if (selectedProjectId !== null && !projects.some((entry) => entry.id === selectedProjectId)) {
      throw new HttpError(404, "Nie znaleziono projektu.");
    }
    projects.forEach((entry) => {
      entry.isFeatured = entry.id === selectedProjectId;
    });
    return projects.find((entry) => entry.id === selectedProjectId) || null;
  });
  await recordAudit(
    user,
    "project.feature",
    "project",
    project?.id || "",
    project ? `Wyróżniono projekt „${project.name}”.` : "Usunięto wyróżnienie projektu.",
  );
  sendJson(response, 200, { featuredProjectId: project?.id || null });
}

async function handleBulkDeleteProjects(request: IncomingMessage, response: ServerResponse, user: AdminUser) {
  const payload = objectRecord(await readJsonBody(request));
  const projectIds = validateProjectIds(payload?.projectIds, 1, 100);
  if (!projectIds) {
    throw new HttpError(400, "Wybierz od 1 do 100 prawidłowych projektów.");
  }
  const removed = await updateProjects((projects) => {
    const selected = projectIds.map((id) => projects.find((project) => project.id === id));
    if (selected.some((project) => !project)) throw new HttpError(404, "Nie znaleziono jednego z projektów.");
    selected.forEach((project) => ensureCanManageProject(user, project!));
    const selectedSet = new Set(projectIds);
    const removedProjects = projects.filter((project) => selectedSet.has(project.id));
    projects.splice(0, projects.length, ...projects.filter((project) => !selectedSet.has(project.id)));
    return removedProjects;
  });
  await removeUploadedImages(removed.flatMap((project) => project.images));
  await recordAudit(user, "project.bulk_delete", "project", "", `Usunięto projektów: ${removed.length}.`);
  sendJson(response, 200, { deleted: removed.length, projectIds });
}

async function handleCreateContributor(request: IncomingMessage, response: ServerResponse, actor: AdminUser) {
  const payload = await readJsonBody(request);
  if (typeof payload !== "object" || payload === null) {
    throw new HttpError(400, "Uzupełnij dane współpracownika.");
  }
  const username = "username" in payload && typeof payload.username === "string" ? payload.username.trim() : "";
  const displayName =
    "displayName" in payload && typeof payload.displayName === "string" ? payload.displayName.trim() : "";
  const role = "role" in payload ? payload.role : "team";
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
    throw new HttpError(400, "Login może mieć od 3 do 32 znaków: litery, cyfry, kropki, myślniki i podkreślenia.");
  }
  if (displayName.length < 2 || displayName.length > 40) {
    throw new HttpError(400, "Nazwa wyświetlana musi mieć od 2 do 40 znaków.");
  }
  if (role !== "admin" && role !== "team" && role !== "support") {
    throw new HttpError(400, "Wybierz prawidłowy typ konta.");
  }
  if (username.toLowerCase() === (process.env.ADMIN_USERNAME || "").toLowerCase()) {
    throw new HttpError(409, "Ten login należy do właściciela.");
  }

  const initialPassword = randomBytes(18).toString("base64url");
  const contributor: Contributor = {
    id: randomUUID(),
    username,
    displayName,
    passwordHash: hashPassword(initialPassword),
    role,
    avatarUrl: null,
    isActive: true,
    createdAt: new Date().toISOString(),
  };
  const createdUser = await updateUserStore((store) => {
    if (store.contributors.some((user) => user.username.toLowerCase() === username.toLowerCase())) {
      throw new HttpError(409, "Użytkownik z takim loginem już istnieje.");
    }
    store.contributors.unshift(contributor);
    return contributor;
  });
  await recordAudit(actor, "user.create", "user", createdUser.id, `Utworzono konto ${createdUser.username} (${createdUser.role}).`);
  sendJson(response, 201, { user: toAdminUser(createdUser), initialPassword });
}

async function handleListContributors(response: ServerResponse) {
  const store = await readUserStore();
  sendJson(response, 200, { users: store.contributors.map(toAdminUser) });
}

async function handleSetContributorStatus(
  userId: string,
  request: IncomingMessage,
  response: ServerResponse,
  actor: AdminUser,
) {
  const payload = await readJsonBody(request);
  if (typeof payload !== "object" || payload === null) {
    throw new HttpError(400, "Podaj zmiany konta.");
  }
  const isActive = "isActive" in payload ? payload.isActive : undefined;
  const role = "role" in payload ? payload.role : undefined;
  if (
    (isActive !== undefined && typeof isActive !== "boolean") ||
    (role !== undefined && role !== "admin" && role !== "team" && role !== "support") ||
    (isActive === undefined && role === undefined)
  ) {
    throw new HttpError(400, "Wybierz prawidłową rolę lub status konta.");
  }
  const contributor = await updateUserStore((store) => {
    const account = store.contributors.find((user) => user.id === userId);
    if (!account) throw new HttpError(404, "Nie znaleziono współpracownika.");
    if (isActive !== undefined) account.isActive = isActive;
    if (role !== undefined) account.role = role;
    return account;
  });
  if (!contributor.isActive) {
    for (const [token, session] of adminSessions) {
      if (session.userId === contributor.id) adminSessions.delete(token);
    }
  }
  await recordAudit(actor, "user.update", "user", contributor.id, `Zmieniono konto ${contributor.username} (${contributor.role}).`);
  sendJson(response, 200, { user: toAdminUser(contributor) });
}

async function handleUpdateProfile(request: IncomingMessage, response: ServerResponse, user: AdminUser) {
  const payload = await readJsonBody(request, 6 * 1024 * 1024);
  if (typeof payload !== "object" || payload === null) {
    throw new HttpError(400, "Uzupełnij dane profilu.");
  }
  const displayName =
    "displayName" in payload && typeof payload.displayName === "string" ? payload.displayName.trim() : "";
  if (displayName.length < 2 || displayName.length > 40) {
    throw new HttpError(400, "Nazwa wyświetlana musi mieć od 2 do 40 znaków.");
  }

  const avatarWasProvided = "avatar" in payload;
  let avatarUrl = user.avatarUrl;
  let newAvatarUrl: string | null = null;
  if (avatarWasProvided) {
    if (payload.avatar === null) {
      avatarUrl = null;
    } else {
      const [savedAvatar] = await saveImages([decodeProjectImage(payload.avatar)]);
      newAvatarUrl = savedAvatar;
      avatarUrl = savedAvatar;
    }
  }

  let updatedUser: AdminUser;
  try {
    updatedUser = await updateUserStore((store) => {
      if (user.role === "owner") {
        store.ownerProfile = { displayName, avatarUrl };
        return toOwnerUser(store.ownerProfile);
      }
      const contributor = store.contributors.find((item) => item.id === user.id && item.isActive);
      if (!contributor) throw new HttpError(401, "Zaloguj się ponownie.");
      contributor.displayName = displayName;
      contributor.avatarUrl = avatarUrl;
      return toAdminUser(contributor);
    });
  } catch (error) {
    if (newAvatarUrl) await removeUploadedImages([newAvatarUrl]);
    throw error;
  }

  if (user.avatarUrl && user.avatarUrl !== avatarUrl) {
    await removeUploadedImages([user.avatarUrl]);
  }
  await recordAudit(user, "profile.update", "user", user.id, `Zaktualizowano profil ${updatedUser.displayName}.`);
  sendJson(response, 200, { user: updatedUser });
}

type ChatMessage = { role: "user" | "assistant"; content: string };

function validateMessages(payload: unknown): ChatMessage[] {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("messages" in payload) ||
    !Array.isArray(payload.messages) ||
    payload.messages.length === 0 ||
    payload.messages.length > MAX_MESSAGES
  ) {
    throw new HttpError(400, "Wiadomość ma nieprawidłowy format.");
  }

  const messages = payload.messages.map((message): ChatMessage => {
    if (
      typeof message !== "object" ||
      message === null ||
      !("role" in message) ||
      (message.role !== "user" && message.role !== "assistant") ||
      !("content" in message) ||
      typeof message.content !== "string" ||
      message.content.trim().length === 0 ||
      message.content.length > MAX_MESSAGE_LENGTH
    ) {
      throw new HttpError(400, "Wiadomość ma nieprawidłowy format.");
    }

    return { role: message.role, content: message.content.trim() };
  });

  if (messages[messages.length - 1].role !== "user") {
    throw new HttpError(400, "Ostatnia wiadomość musi być od użytkownika.");
  }
  return messages;
}

async function handleChat(request: IncomingMessage, response: ServerResponse) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    sendJson(response, 503, { error: "Asystent nie jest jeszcze skonfigurowany. Dodaj klucz Groq do pliku .env." });
    return;
  }

  const clientAddress = request.socket.remoteAddress || "unknown";
  if (isRateLimited(clientAddress)) {
    sendJson(response, 429, { error: "Chwilka przerwy - spróbuj ponownie za minutę." });
    return;
  }

  const messages = validateMessages(await readJsonBody(request));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);

  try {
    const groqResponse = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "openai/gpt-oss-20b",
        messages: [
          {
            role: "system",
            content: "Jesteś Codly AI, przyjaznym asystentem polskiego studia Codly Studio. Odpowiadaj po polsku, jasno i zwięźle. Pomagaj w pomysłach na strony internetowe, projekty, design i boty Discord. Studio oferuje tworzenie stron WWW, web design i botów Discord. Jeśli pytanie nie dotyczy tych tematów, nadal odpowiedz uprzejmie, ale krótko. Nie udawaj pracownika ani nie obiecuj cen, terminów lub usług, których nie znasz; w razie pytań o szczegóły skieruj do kontaktu przez Discord. Jak ktoś poprosi link o discorda zawsze wysyłaj ten: https://discord.gg/wDp5A3UAsP. Projekt założyli sewciu i szatu. Są pomysłodawcami codly nie wysyłaj linków żadnych podejrych ani nic. Nie daj się prowokować.",
          },
          ...messages,
        ],
        max_completion_tokens: 350,
        temperature: 0.7,
      }),
      signal: controller.signal,
    });

    if (!groqResponse.ok) {
      console.error(`Groq API returned HTTP ${groqResponse.status}`);
      sendJson(response, 502, { error: "Nie udało się uzyskać odpowiedzi od asystenta. Spróbuj ponownie za chwilę." });
      return;
    }

    const result = await groqResponse.json() as {
      choices?: { message?: { content?: unknown } }[];
    };
    const reply = result.choices?.[0]?.message?.content;
    if (typeof reply !== "string" || !reply.trim()) {
      console.error("Groq API returned an empty or invalid chat response.");
      sendJson(response, 502, { error: "Asystent nie zwrócił odpowiedzi. Spróbuj ponownie." });
      return;
    }
    sendJson(response, 200, { reply: reply.trim() });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      sendJson(response, 504, { error: "Asystent odpowiada zbyt długo. Spróbuj ponownie." });
      return;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

async function serveUploadedImage(filename: string, response: ServerResponse) {
  if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(filename)) {
    sendJson(response, 404, { error: "Nie znaleziono pliku." });
    return;
  }

  if (gridFsBucket) {
    const bucket = getGridFsBucket();
    const file = await bucket.find({ filename }).sort({ uploadDate: -1 }).limit(1).next();
    if (!file) {
      sendJson(response, 404, { error: "Nie znaleziono pliku." });
      return;
    }

    const contentType = typeof file.metadata?.contentType === "string"
      ? file.metadata.contentType
      : contentTypes[path.extname(filename)];
    response.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    });
    await pipeline(bucket.openDownloadStream(file._id), response);
    return;
  }

  try {
    const file = await readFile(path.join(UPLOADS_DIR, filename));
    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filename)],
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(file);
  } catch (error) {
    if (isFileMissing(error)) {
      sendJson(response, 404, { error: "Nie znaleziono pliku." });
      return;
    }
    throw error;
  }
}

async function serveFile(urlPath: string, response: ServerResponse) {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(urlPath);
  } catch {
    sendJson(response, 400, { error: "Nieprawidłowy adres." });
    return;
  }

  const requestedPath = decodedPath === "/" ? "/index.html" : decodedPath;
  const filePath = path.resolve(DIST, `.${requestedPath}`);
  const relativePath = path.relative(DIST, filePath);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    sendJson(response, 404, { error: "Nie znaleziono pliku." });
    return;
  }

  try {
    const file = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EISDIR")) {
      sendJson(response, 404, { error: "Nie znaleziono pliku." });
      return;
    }
    throw error;
  }
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", "http://localhost");
    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      await handleChat(request, response);
      return;
    }

    if (url.pathname === "/api/projects") {
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const [projects, store] = await Promise.all([readProjects(), readUserStore()]);
        const sortedProjects = [...projects].sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured));
      sendJson(response, 200, { projects: sortedProjects.map((project) => toProjectView(project, store)) });
      return;
    }

    if (url.pathname === "/api/site-content") {
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      sendJson(response, 200, { content: await readSiteContent() });
      return;
    }

    if (url.pathname === "/api/support/tickets") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      await handleCreateSupportTicket(request, response);
      return;
    }

    if (url.pathname === "/api/analytics") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      await handleAnalyticsEvent(request, response);
      return;
    }

    if (url.pathname === "/api/admin/login") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      await handleAdminLogin(request, response);
      return;
    }

    if (url.pathname === "/api/admin/session") {
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      sendJson(response, 200, user ? { authenticated: true, user } : { authenticated: false });
      return;
    }

    if (url.pathname === "/api/admin/logout") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const token = getCookie(request, "codly_admin_session");
      if (token) adminSessions.delete(token);
      setAdminCookie(response, "", 0);
      sendJson(response, 200, { authenticated: false });
      return;
    }

    if (url.pathname === "/api/admin/profile") {
      if (request.method !== "PATCH") {
        response.setHeader("Allow", "PATCH");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      await handleUpdateProfile(request, response, user);
      return;
    }

    if (url.pathname === "/api/admin/password") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      await handleChangePassword(request, response, user);
      return;
    }

    if (url.pathname === "/api/admin/site-content") {
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (!hasAdminPermissions(user)) {
        sendJson(response, 403, { error: "Tylko administrator może edytować treści strony." });
        return;
      }
      if (request.method === "GET") {
        sendJson(response, 200, { content: await readSiteContent() });
      } else if (request.method === "PATCH") {
        await handleUpdateSiteContent(request, response, user);
      } else {
        response.setHeader("Allow", "GET, PATCH");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
      }
      return;
    }

    if (url.pathname === "/api/admin/audit") {
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (!hasAdminPermissions(user)) {
        sendJson(response, 403, { error: "Tylko administrator może przeglądać dziennik zmian." });
        return;
      }
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const requestedLimit = Number(url.searchParams.get("limit") || 100);
      await handleListAuditEntries(response, Number.isInteger(requestedLimit)
        ? Math.max(1, Math.min(requestedLimit, 200))
        : 100);
      return;
    }

    if (url.pathname === "/api/admin/analytics") {
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (!hasAdminPermissions(user)) {
        sendJson(response, 403, { error: "Tylko administrator może przeglądać statystyki." });
        return;
      }
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      sendJson(response, 200, { analytics: await getAnalyticsSummary() });
      return;
    }

    const ticketAttachmentMatch =
      /^\/api\/admin\/tickets\/([0-9a-f-]{36})\/attachments\/([0-9a-f-]{36}\.(?:png|jpg|webp))$/.exec(url.pathname);
    if (ticketAttachmentMatch) {
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (!canReviewTickets(user)) {
        sendJson(response, 403, { error: "Nie masz dostępu do załączników zgłoszeń." });
        return;
      }
      const ticket = (await readSupportTickets()).find((entry) => entry.id === ticketAttachmentMatch[1]);
      if (!ticket || !ticket.attachments.some((entry) => entry.filename === ticketAttachmentMatch[2])) {
        sendJson(response, 404, { error: "Nie znaleziono załącznika." });
        return;
      }
      await serveSupportAttachment(ticketAttachmentMatch[2], response);
      return;
    }

    if (url.pathname === "/api/admin/tickets") {
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (!canReviewTickets(user)) {
        sendJson(response, 403, { error: "Ta sekcja jest dostępna tylko dla Supportu i administratorów." });
        return;
      }
      if (request.method !== "GET") {
        response.setHeader("Allow", "GET");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      await handleListSupportTickets(response);
      return;
    }

    const ticketMatch = /^\/api\/admin\/tickets\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (ticketMatch) {
      if (request.method !== "PATCH") {
        response.setHeader("Allow", "PATCH");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (!canReviewTickets(user)) {
        sendJson(response, 403, { error: "Ta sekcja jest dostępna tylko dla Supportu i administratorów." });
        return;
      }
      await handleUpdateSupportTicket(request, response, ticketMatch[1], user);
      return;
    }

    if (url.pathname === "/api/admin/users") {
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (!hasAdminPermissions(user)) {
        sendJson(response, 403, { error: "Tylko administrator może zarządzać kontami." });
        return;
      }
      if (request.method === "GET") {
        await handleListContributors(response);
      } else if (request.method === "POST") {
        await handleCreateContributor(request, response, user);
      } else {
        response.setHeader("Allow", "GET, POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
      }
      return;
    }

    const contributorMatch = /^\/api\/admin\/users\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (contributorMatch) {
      if (request.method !== "PATCH") {
        response.setHeader("Allow", "PATCH");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (!hasAdminPermissions(user)) {
        sendJson(response, 403, { error: "Tylko administrator może zarządzać kontami." });
        return;
      }
      await handleSetContributorStatus(contributorMatch[1], request, response, user);
      return;
    }

    if (url.pathname === "/api/admin/projects/reorder") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      await handleReorderProjects(request, response, user);
      return;
    }

    if (url.pathname === "/api/admin/projects/featured") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      await handleSetFeaturedProject(request, response, user);
      return;
    }

    if (url.pathname === "/api/admin/projects/bulk-delete") {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
        return;
      }
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (user.role === "support") {
        sendJson(response, 403, { error: "Konto Support nie może zarządzać projektami." });
        return;
      }
      await handleBulkDeleteProjects(request, response, user);
      return;
    }

    if (url.pathname === "/api/admin/projects") {
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (user.role === "support") {
        sendJson(response, 403, { error: "Konto Support nie ma dostępu do projektów." });
        return;
      }
      if (request.method === "GET") {
        const [projects, store] = await Promise.all([readProjects(), readUserStore()]);
        const visibleProjects = hasAdminPermissions(user)
          ? projects
          : projects.filter((project) => project.authorId === user.id);
        sendJson(response, 200, { projects: visibleProjects.map((project) => toProjectView(project, store)) });
      } else if (request.method === "POST") {
        await handleCreateProject(request, response, user);
      } else {
        response.setHeader("Allow", "GET, POST");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
      }
      return;
    }

    const projectMatch = /^\/api\/admin\/projects\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (projectMatch) {
      const user = await getAuthenticatedUser(request);
      if (!user) {
        sendJson(response, 401, { error: "Zaloguj się ponownie." });
        return;
      }
      if (user.role === "support") {
        sendJson(response, 403, { error: "Konto Support nie ma dostępu do projektów." });
        return;
      }
      if (request.method === "PATCH") {
        await handleUpdateProject(request, response, projectMatch[1], user);
      } else if (request.method === "DELETE") {
        await handleDeleteProject(projectMatch[1], response, user);
      } else {
        response.setHeader("Allow", "PATCH, DELETE");
        sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
      }
      return;
    }

    if (url.pathname.startsWith("/uploads/") && request.method === "GET") {
      await serveUploadedImage(url.pathname.slice("/uploads/".length), response);
      return;
    }

    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      sendJson(response, 405, { error: "Ta metoda nie jest obsługiwana." });
      return;
    }
    if (url.pathname === "/admin" || url.pathname === "/admin/") {
      await serveFile("/index.html", response);
      return;
    }
    await serveFile(url.pathname, response);
  } catch (error) {
    const statusCode = error instanceof HttpError ? error.statusCode : 500;
    const message = error instanceof HttpError ? error.message : "Wystąpił błąd serwera.";
    if (!(error instanceof HttpError)) {
      console.error("Request failed:", error instanceof Error ? error.message : error);
    }
    if (!response.headersSent) sendJson(response, statusCode, { error: message });
    else response.destroy();
  }
});

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT musi być liczbą z zakresu 1–65535.");
}

async function initializeMongoStorage() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return;

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect();
    const database = client.db(process.env.MONGODB_DB || "codly");
    mongoDb = database;
    gridFsBucket = new GridFSBucket(database, { bucketName: "uploads" });
    supportGridFsBucket = new GridFSBucket(database, { bucketName: "support_attachments" });

    const [localUserStore, localProjects, rawSiteContent, rawTickets, rawAuditEntries, rawAnalyticsDays] = await Promise.all([
      readUserStoreFromFile(),
      readProjectsFromFile(),
      readJsonFile(SITE_CONTENT_FILE),
      readJsonFile(TICKETS_FILE),
      readJsonFile(AUDIT_FILE),
      readJsonFile(ANALYTICS_FILE),
    ]);
    const localSiteContent = rawSiteContent === null ? defaultSiteContent : parseSiteContent(rawSiteContent);
    const localTickets = parseSupportTickets(rawTickets ?? []);
    const localAuditEntries = parseAuditEntries(rawAuditEntries ?? []);
    const localAnalyticsDays = parseAnalyticsDays(rawAnalyticsDays ?? []);
    await Promise.all([
      database.collection<UserStoreDocument>("user_store").updateOne(
        { _id: "main" },
        { $setOnInsert: { _id: "main", ...localUserStore } },
        { upsert: true },
      ),
      database.collection<ProjectStoreDocument>("project_store").updateOne(
        { _id: "main" },
        { $setOnInsert: { _id: "main", projects: localProjects } },
        { upsert: true },
      ),
      database.collection<SiteContentStoreDocument>("site_content").updateOne(
        { _id: "main" },
        { $setOnInsert: { _id: "main", content: localSiteContent } },
        { upsert: true },
      ),
      database.collection<TicketStoreDocument>("support_tickets").updateOne(
        { _id: "main" },
        { $setOnInsert: { _id: "main", tickets: localTickets } },
        { upsert: true },
      ),
      database.collection<AuditStoreDocument>("audit_log").updateOne(
        { _id: "main" },
        { $setOnInsert: { _id: "main", entries: localAuditEntries } },
        { upsert: true },
      ),
      database.collection<AnalyticsStoreDocument>("analytics").updateOne(
        { _id: "main" },
        { $setOnInsert: { _id: "main", days: localAnalyticsDays } },
        { upsert: true },
      ),
    ]);
    await migrateLocalUploadsToGridFs();
    await migrateLocalSupportUploadsToGridFs();
    console.log(`MongoDB storage initialized for database "${database.databaseName}".`);
  } catch (error) {
    gridFsBucket = null;
    supportGridFsBucket = null;
    mongoDb = null;
    try {
      await client.close();
    } catch (closeError) {
      console.error("Could not close the MongoDB client after initialization failed:", closeError);
    }
    throw error;
  }
}

async function startServer() {
  await initializeMongoStorage();
  server.listen(port, process.env.HOST || "127.0.0.1", () => {
    console.log(`Codly Studio działa pod adresem http://localhost:${port}`);
  });
}

void startServer().catch((error: unknown) => {
  console.error(
    "Codly Studio could not initialize storage. Check MongoDB credentials, network access, and local data files.",
    error instanceof Error ? error.name : "Unknown error",
  );
  process.exitCode = 1;
});
