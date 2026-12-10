const target = document.querySelector("#check");
const channel = new URL(location.href).searchParams.get("channel");
const message = (data) => parent.postMessage({ ...data, channel }, target.dataset.parent);
if (typeof turnstile === "undefined" || !target) {
  message({ type: "cloud-check-error" });
} else {
  turnstile.render(target, {
    sitekey: target.dataset.sitekey,
    action: "diff_admit",
    language: "ja",
    "response-field": false,
    callback: (proof) => message({ type: "cloud-check-ok", proof }),
    "error-callback": () => message({ type: "cloud-check-error" }),
    "expired-callback": () => message({ type: "cloud-check-expired" }),
  });
}
