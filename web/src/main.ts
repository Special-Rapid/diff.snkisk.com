import { mount } from "svelte";
import App from "./App.svelte";
import "./styles.css";

const host = document.getElementById("app");
if (!host) throw new Error("Missing application host");
mount(App, { target: host });
