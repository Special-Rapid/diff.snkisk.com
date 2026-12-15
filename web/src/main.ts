import { mount } from "svelte";
import { splitEnabled } from "./trial";
import App from "./App.svelte";
import "./styles.css";

const host = document.getElementById("app");
if (!host) throw new Error("Missing application host");
if (import.meta.env.MODE === "isolated") {
  mount(App, { target: host });
} else {
  host.textContent = "比較画面を準備しています…";
  void splitEnabled().then(split => {
    host.textContent = "";
    mount(App, { target: host, props: { split } });
  });
}
