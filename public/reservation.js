"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const { api, state, showToast, qs } = window.BrewAndBite;
  const form = qs("#reservationForm");
  const date = qs("input[name='date']");
  date.min = new Date().toISOString().slice(0,10);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(form);
    const body = {
      customerName:data.get("customerName"),
      phone:data.get("phone"),
      date:data.get("date"),
      time:data.get("time"),
      guests:Number(data.get("guests")),
      requests:data.get("requests")
    };
    try {
      const result = await api("/api/reservations", { method:"POST", body:JSON.stringify(body) });
      const settings = state.settings;
      const message = [
        "Hello Jaini Food,",
        "I would like to request a table.",
        `Reservation request: #${result.reservation.id}`,
        `Name: ${body.customerName}`,
        `Phone: ${body.phone}`,
        `Date: ${body.date}`,
        `Time: ${body.time}`,
        `Guests: ${body.guests}`,
        body.requests ? `Requests: ${body.requests}` : ""
      ].filter(Boolean).join("\n");
      const number = (settings.whatsapp || "+918005616804").replace(/\D/g, "");
      window.open(`https://wa.me/${number}?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer");
      showToast("Reservation request opened in WhatsApp");
    } catch (error) {
      qs("#reservationError").textContent = error.message;
    }
  });
});
