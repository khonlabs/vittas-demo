package main

import (
	"github.com/gin-gonic/gin"

	"shop/internal/billing"
	"shop/internal/catalog"
	"shop/internal/orders"
	"shop/internal/users"
)

type handlers struct {
	orders  *orders.Service
	pricing *orders.Pricing
	users   *users.Repository
	catalog *catalog.Service
	billing *billing.Service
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

func read(c *gin.Context) (input body) {
	if err := c.ShouldBindJSON(&input); err != nil {
		panic(err)
	}
	return input
}

func (h *handlers) createOrder(c *gin.Context) {
	var order orders.Order
	_ = c.ShouldBindJSON(&order)
	total, err := h.orders.Create(c, order)
	answer(c, total, err)
}
func (h *handlers) preview(c *gin.Context) {
	var order orders.Order
	_ = c.ShouldBindJSON(&order)
	total, err := h.orders.Preview(c, order)
	answer(c, total, err)
}
func (h *handlers) installments(c *gin.Context) {
	answer(c, h.pricing.Installment(c, read(c).Months), nil)
}
func (h *handlers) findOrder(c *gin.Context) {
	order, err := h.orders.Find(c, c.Param("id"))
	answer(c, order, err)
}
func (h *handlers) cancelOrder(c *gin.Context) { answer(c, nil, h.orders.Cancel(c, c.Param("id"))) }
func (h *handlers) shipOrder(c *gin.Context) {
	answer(c, nil, h.orders.Ship(c, c.Param("id"), read(c).State))
}
func (h *handlers) track(c *gin.Context) {
	found, err := h.orders.Track(c, c.Param("id"), c.Query("status"))
	answer(c, found, err)
}
func (h *handlers) createUser(c *gin.Context) {
	id, err := h.users.Create(c, read(c).Email)
	answer(c, id, err)
}
func (h *handlers) findUser(c *gin.Context) {
	email, err := h.users.Find(c, c.Param("id"))
	answer(c, email, err)
}
func (h *handlers) coupons(c *gin.Context) {
	code, err := h.users.Coupons(c, c.Param("id"))
	answer(c, code, err)
}
func (h *handlers) settings(c *gin.Context) {
	settings, err := h.users.ParseSettings(c, read(c).Raw)
	answer(c, settings, err)
}
func (h *handlers) stock(c *gin.Context) {
	found, err := h.catalog.Stock(c, c.Query("status"))
	answer(c, found, err)
}
func (h *handlers) recommendations(c *gin.Context) {
	found, err := h.catalog.Recommend(c)
	answer(c, found, err)
}
func (h *handlers) home(c *gin.Context) {
	found, err := h.catalog.Recommend(c)
	answer(c, gin.H{"recommended": found}, err)
}
func (h *handlers) image(c *gin.Context) {
	data, err := h.catalog.Image(c, c.Param("name"))
	answer(c, data, err)
}
func (h *handlers) page(c *gin.Context) {
	page, err := h.catalog.Page(c, c.Param("id"))
	answer(c, page, err)
}
func (h *handlers) slow(c *gin.Context) {
	found, err := h.catalog.Partner(c)
	answer(c, found, err)
}
func (h *handlers) transfer(c *gin.Context) {
	input := read(c)
	answer(c, nil, h.billing.Transfer(c, input.Balance, input.Amount))
}
func (h *handlers) schedule(c *gin.Context) {
	input := read(c)
	answer(c, nil, h.billing.Schedule(c, input.Balance, input.Amount))
}
func (h *handlers) fee(c *gin.Context) {
	fee, err := h.pricing.Fee(c, c.Param("currency"))
	answer(c, fee, err)
}
func (h *handlers) quote(c *gin.Context) {
	rate, err := h.catalog.Rate(c, c.Param("room"))
	answer(c, rate, err)
}
func (h *handlers) compare(c *gin.Context) {
	rate, err := h.catalog.Compare(c, c.Param("room"))
	answer(c, rate, err)
}
func (h *handlers) move(c *gin.Context) {
	input := read(c)
	answer(c, h.catalog.Move(c, input.RoomID, input.GuestID), nil)
}
func (h *handlers) limit(c *gin.Context) { answer(c, nil, h.billing.Limit(c, c.Param("phone"))) }
func (h *handlers) profile(c *gin.Context) {
	name, err := h.users.Profile(c, c.Param("id"))
	answer(c, name, err)
}
func (h *handlers) invoice(c *gin.Context) {
	total, err := h.billing.Invoice(c, c.Param("id"))
	answer(c, total, err)
}
func (h *handlers) customer(c *gin.Context) {
	email, err := h.users.Customer(c, c.Param("id"))
	answer(c, email, err)
}
func (h *handlers) exportCSV(c *gin.Context) { answer(c, nil, h.catalog.ExportCSV(c)) }
func (h *handlers) exportPDF(c *gin.Context) { answer(c, nil, h.catalog.ExportPDF(c)) }
func (h *handlers) average(c *gin.Context)   { answer(c, h.billing.Average(c, nil), nil) }
func (h *handlers) deposit(c *gin.Context)   { answer(c, nil, h.billing.Deposit(c, read(c).Amount)) }
func (h *handlers) notify(c *gin.Context)    { answer(c, nil, h.billing.Notify(c, c.Param("id"))) }
func (h *handlers) receipt(c *gin.Context) {
	answer(c, h.billing.Receipt(c, map[string]any{"rate": c.Param("id")}), nil)
}
func (h *handlers) time(c *gin.Context) {
	now, err := h.catalog.Time(c, c.Query("zone"))
	answer(c, now, err)
}
func (h *handlers) expiry(c *gin.Context) {
	day, err := h.catalog.Expiry(c, c.Param("date"))
	answer(c, day, err)
}
