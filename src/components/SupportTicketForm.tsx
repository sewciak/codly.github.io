import { useState, type ChangeEvent, type FormEvent } from "react";

const MAX_FILES = 3;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string"
      ? resolve(reader.result)
      : reject(new Error("Nie udało się odczytać zdjęcia."));
    reader.onerror = () => reject(new Error("Nie udało się odczytać zdjęcia."));
    reader.readAsDataURL(file);
  });
}

function SupportTicketForm() {
  const [email, setEmail] = useState("");
  const [discordName, setDiscordName] = useState("");
  const [problem, setProblem] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [isSending, setIsSending] = useState(false);

  const handleFilesChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length + selected.length > MAX_FILES) {
      setIsError(true);
      setMessage(`Możesz dodać maksymalnie ${MAX_FILES} zdjęcia.`);
      return;
    }
    if (selected.some((file) => file.size > MAX_FILE_BYTES)) {
      setIsError(true);
      setMessage("Każde zdjęcie może mieć maksymalnie 4 MB.");
      return;
    }
    setFiles((current) => [...current, ...selected]);
    setMessage("");
    setIsError(false);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsSending(true);
    setMessage("");
    setIsError(false);
    try {
      const attachments = await Promise.all(files.map(async (file) => ({
        name: file.name,
        data: await fileToDataUrl(file),
      })));
      const response = await fetch("/api/support/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, discordName, problem, attachments }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Nie udało się wysłać zgłoszenia.");
      setEmail("");
      setDiscordName("");
      setProblem("");
      setFiles([]);
      setMessage("Zgłoszenie zostało wysłane. Zespół Supportu odezwie się na podany adres.");
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : "Nie udało się wysłać zgłoszenia.");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <section className="support-ticket-form-wrap" aria-labelledby="support-ticket-title">
      <div className="support-ticket-intro">
        <span className="tag">POTRZEBUJESZ POMOCY?</span>
        <h3 id="support-ticket-title">Napisz do Supportu</h3>
        <p>Opisz problem, a zgłoszenie trafi bezpośrednio do naszego zespołu.</p>
      </div>
      <form className="support-ticket-form" onSubmit={handleSubmit}>
        <label>
          Adres Gmail
          <input
            type="email"
            autoComplete="email"
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="twoj@email.com"
            required
          />
        </label>
        <label>
          Nick Discord
          <input
            maxLength={80}
            minLength={2}
            value={discordName}
            onChange={(event) => setDiscordName(event.target.value)}
            placeholder="np. sewciu"
            required
          />
        </label>
        <label className="support-ticket-problem">
          Problem
          <textarea
            rows={5}
            minLength={10}
            maxLength={3000}
            value={problem}
            onChange={(event) => setProblem(event.target.value)}
            placeholder="Opisz, co się stało i w czym możemy pomóc..."
            required
          />
          <small>{problem.length}/3000</small>
        </label>
        <label className="support-ticket-file">
          Zdjęcia <span>(opcjonalnie)</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={handleFilesChange} />
          <small>Do 3 zdjęć · PNG, JPG lub WebP · maks. 4 MB każde</small>
        </label>
        {files.length > 0 && (
          <div className="support-ticket-files" aria-label="Wybrane zdjęcia">
            {files.map((file, index) => (
              <span className="support-ticket-file-chip" key={`${file.name}-${index}`}>
                <i className="fi-rr-picture" aria-hidden="true" />
                {file.name}
                <button
                  type="button"
                  aria-label={`Usuń zdjęcie ${file.name}`}
                  onClick={() => setFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))}
                >×</button>
              </span>
            ))}
          </div>
        )}
        {message && <p className={`support-ticket-message${isError ? " is-error" : ""}`} role="status">{message}</p>}
        <button className="button support-ticket-submit" type="submit" disabled={isSending}>
          {isSending ? "Wysyłam zgłoszenie..." : "Wyślij zgłoszenie"}
          <i className="fi-rr-arrow-up-right" aria-hidden="true" />
        </button>
      </form>
    </section>
  );
}

export default SupportTicketForm;
