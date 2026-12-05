import { createRoot } from "react-dom/client";
import logoUrl from "../assets/logo.png";
import AdminPage from "./components/AdminPage";
import App from "./App";
import "./../style.css";

const favicon = document.createElement("link");
favicon.rel = "icon";
favicon.type = "image/png";
favicon.href = logoUrl;
document.head.append(favicon);

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Nie znaleziono elementu #root.");
}

const Page = window.location.pathname === "/admin" || window.location.pathname === "/admin/"
  ? AdminPage
  : App;

createRoot(rootElement).render(<Page />);
