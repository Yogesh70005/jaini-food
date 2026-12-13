"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const { api, state, loadDishes, loadUser, cartTotal, money, showToast, qs } = window.BrewAndBite;
  await Promise.all([loadDishes(), loadUser()]);
  if (!state.user) {
    location.href = "/account";
    return;
  }
  if (!state.cart.length) {
    location.href = "/cart";
    return;
  }

  function renderTotals() {
    const subtotal = cartTotal();
    const delivery = qs("select[name='orderType']").value === "delivery" ? Number(state.settings.delivery_fee || 30) : 0;
    const tax = Math.round(subtotal * Number(state.settings.tax_percent || 5) / 100);
    qs("#checkoutSubtotal").textContent = money(subtotal);
    qs("#checkoutDelivery").textContent = money(delivery);
    qs("#checkoutTax").textContent = money(tax);
    qs("#checkoutTotal").textContent = money(subtotal + delivery + tax);
    const address = qs("#addressField");
    address.hidden = delivery === 0;
    qs("textarea[name='address']").required = delivery > 0;
  }

  qs("select[name='orderType']").addEventListener("change", renderTotals);
  qs("#checkoutForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body = {
      customerName:data.get("customerName"),
      phone:data.get("phone"),
      address:data.get("address"),
      orderType:data.get("orderType"),
      paymentMethod:data.get("paymentMethod"),
      items:state.cart.map(item => ({ id:item.id, quantity:item.qty }))
    };
    try {
      const result = await api("/api/orders", {
        method:"POST",
        headers:{ "Idempotency-Key":crypto.randomUUID() },
        body:JSON.stringify(body)
      });
      state.cart = [];
      localStorage.setItem("brew-bite-cart", "[]");
      showToast(`Demo order ${result.order.id} placed`);
      setTimeout(() => location.href = "/account", 900);
    } catch (error) {
      qs("#checkoutError").textContent = error.message;
    }
  });
  renderTotals();
});
