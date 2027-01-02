package api

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"

	"shop/internal/billing"
	"shop/internal/catalog"
	"shop/internal/orders"
	"shop/internal/respond"
	"shop/internal/users"
)

type Handlers struct {
	Orders  *orders.Service
	Pricing *orders.Pricing
	Users   *users.Repository
	Catalog *catalog.Service
	Billing *billing.Service
}

type body struct {
	Email   string `json:"email"`
	Raw     string `json:"raw"`
	State   string `json:"state"`
	Months  int    `json:"months"`
	Balance int    `json:"balance"`
	Amount  int    `json:"amount"`
	RoomID  string `json:"roomId"`
	GuestID string `json:"guestId"`
}

func read(r *http.Request) (input body) {
	_ = json.NewDecoder(r.Body).Decode(&input)
	return input
}

func (h *Handlers) CreateOrder(w http.ResponseWriter, r *http.Request) {
	var order orders.Order
	_ = json.NewDecoder(r.Body).Decode(&order)
	total, err := h.Orders.Create(r.Context(), order)
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, total)
}
func (h *Handlers) Preview(w http.ResponseWriter, r *http.Request) {
	var order orders.Order
	_ = json.NewDecoder(r.Body).Decode(&order)
	total, err := h.Orders.Preview(r.Context(), order)
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, total)
}
func (h *Handlers) Installments(w http.ResponseWriter, r *http.Request) {
	respond.JSON(w, 200, h.Pricing.Installment(r.Context(), read(r).Months))
}
func (h *Handlers) FindOrder(w http.ResponseWriter, r *http.Request) {
	order, err := h.Orders.Find(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, order)
}
func (h *Handlers) CancelOrder(w http.ResponseWriter, r *http.Request) {
	if err := h.Orders.Cancel(r.Context(), chi.URLParam(r, "id")); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) ShipOrder(w http.ResponseWriter, r *http.Request) {
	if err := h.Orders.Ship(r.Context(), chi.URLParam(r, "id"), read(r).State); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) Track(w http.ResponseWriter, r *http.Request) {
	found, err := h.Orders.Track(r.Context(), chi.URLParam(r, "id"), r.URL.Query().Get("status"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, found)
}
func (h *Handlers) CreateUser(w http.ResponseWriter, r *http.Request) {
	id, err := h.Users.Create(r.Context(), read(r).Email)
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, id)
}
func (h *Handlers) FindUser(w http.ResponseWriter, r *http.Request) {
	email, err := h.Users.Find(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, email)
}
func (h *Handlers) Coupons(w http.ResponseWriter, r *http.Request) {
	code, err := h.Users.Coupons(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, code)
}
func (h *Handlers) Settings(w http.ResponseWriter, r *http.Request) {
	settings, err := h.Users.ParseSettings(r.Context(), read(r).Raw)
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, settings)
}
func (h *Handlers) Stock(w http.ResponseWriter, r *http.Request) {
	found, err := h.Catalog.Stock(r.Context(), r.URL.Query().Get("status"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, found)
}
func (h *Handlers) Recommendations(w http.ResponseWriter, r *http.Request) {
	found, err := h.Catalog.Recommend(r.Context())
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, found)
}
func (h *Handlers) Home(w http.ResponseWriter, r *http.Request) {
	found, err := h.Catalog.Recommend(r.Context())
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, map[string]any{"recommended": found})
}
func (h *Handlers) Image(w http.ResponseWriter, r *http.Request) {
	data, err := h.Catalog.Image(r.Context(), chi.URLParam(r, "name"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, data)
}
func (h *Handlers) Page(w http.ResponseWriter, r *http.Request) {
	page, err := h.Catalog.Page(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, page)
}
func (h *Handlers) Slow(w http.ResponseWriter, r *http.Request) {
	found, err := h.Catalog.Partner(r.Context())
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, found)
}
func (h *Handlers) Transfer(w http.ResponseWriter, r *http.Request) {
	input := read(r)
	if err := h.Billing.Transfer(r.Context(), input.Balance, input.Amount); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) Schedule(w http.ResponseWriter, r *http.Request) {
	input := read(r)
	if err := h.Billing.Schedule(r.Context(), input.Balance, input.Amount); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) Fee(w http.ResponseWriter, r *http.Request) {
	fee, err := h.Pricing.Fee(r.Context(), chi.URLParam(r, "currency"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, fee)
}
func (h *Handlers) Quote(w http.ResponseWriter, r *http.Request) {
	rate, err := h.Catalog.Rate(r.Context(), chi.URLParam(r, "room"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, rate)
}
func (h *Handlers) Compare(w http.ResponseWriter, r *http.Request) {
	rate, err := h.Catalog.Compare(r.Context(), chi.URLParam(r, "room"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, rate)
}
func (h *Handlers) Move(w http.ResponseWriter, r *http.Request) {
	input := read(r)
	respond.JSON(w, 200, h.Catalog.Move(r.Context(), input.RoomID, input.GuestID))
}
func (h *Handlers) Limit(w http.ResponseWriter, r *http.Request) {
	if err := h.Billing.Limit(r.Context(), chi.URLParam(r, "phone")); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) Profile(w http.ResponseWriter, r *http.Request) {
	name, err := h.Users.Profile(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, name)
}
func (h *Handlers) Invoice(w http.ResponseWriter, r *http.Request) {
	total, err := h.Billing.Invoice(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, total)
}
func (h *Handlers) Customer(w http.ResponseWriter, r *http.Request) {
	email, err := h.Users.Customer(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, email)
}
func (h *Handlers) ExportCSV(w http.ResponseWriter, r *http.Request) {
	if err := h.Catalog.ExportCSV(r.Context()); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) ExportPDF(w http.ResponseWriter, r *http.Request) {
	if err := h.Catalog.ExportPDF(r.Context()); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) Average(w http.ResponseWriter, r *http.Request)   { respond.JSON(w, 200, h.Billing.Average(r.Context(), nil)) }
func (h *Handlers) Deposit(w http.ResponseWriter, r *http.Request)   {
	if err := h.Billing.Deposit(r.Context(), read(r).Amount); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) Notify(w http.ResponseWriter, r *http.Request)    {
	if err := h.Billing.Notify(r.Context(), chi.URLParam(r, "id")); err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, nil)
}
func (h *Handlers) Receipt(w http.ResponseWriter, r *http.Request) {
	respond.JSON(w, 200, h.Billing.Receipt(r.Context(), map[string]any{"rate": chi.URLParam(r, "id")}))
}
func (h *Handlers) Time(w http.ResponseWriter, r *http.Request) {
	now, err := h.Catalog.Time(r.Context(), r.URL.Query().Get("zone"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, now)
}
func (h *Handlers) Expiry(w http.ResponseWriter, r *http.Request) {
	day, err := h.Catalog.Expiry(r.Context(), chi.URLParam(r, "date"))
	if err != nil {
		respond.Error(w, r, err)
		return
	}
	respond.JSON(w, 200, day)
}
