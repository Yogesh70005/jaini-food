"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const lightbox = document.querySelector("#lightbox");
  const image = lightbox.querySelector("img");
  document.querySelector("#galleryGrid").addEventListener("click", event => {
    const item = event.target.closest("[data-gallery]");
    if (!item) return;
    image.src = item.dataset.gallery;
    image.alt = item.querySelector("img").alt;
    lightbox.classList.add("open");
    lightbox.setAttribute("aria-hidden", "false");
  });
  lightbox.querySelector("button").addEventListener("click", () => {
    lightbox.classList.remove("open");
    lightbox.setAttribute("aria-hidden", "true");
  });
  lightbox.addEventListener("click", event => {
    if (event.target === lightbox) lightbox.querySelector("button").click();
  });
});
