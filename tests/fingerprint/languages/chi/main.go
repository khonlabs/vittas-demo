package main

import (
	"database/sql"
	"net/http"
	"os"

	"github.com/go-chi/chi/v5/middleware"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/khonlabs/vittas-poc/sdks/go/vittaschi"
	"github.com/khonlabs/vittas-poc/sdks/go/vittassql"

	"shop/internal/api"
	"shop/internal/billing"
	"shop/internal/catalog"
	"shop/internal/orders"
	"shop/internal/respond"
	"shop/internal/users"
)

type Session struct{ UserID string }

func sessionOf(r *http.Request) *Session { return nil }

func migrate(db *sql.DB) {
	for _, query := range []string{
		"CREATE TABLE IF NOT EXISTS go_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE)",
		"CREATE TABLE IF NOT EXISTS go_customers (id uuid PRIMARY KEY, email text)",
		"CREATE TABLE IF NOT EXISTS go_profiles (id uuid PRIMARY KEY, name text)",
		"CREATE TABLE IF NOT EXISTS go_invoices (id uuid PRIMARY KEY, total int)",
		"CREATE TABLE IF NOT EXISTS go_deposits (amount numeric(8, 2))",
	} {
		if _, err := db.Exec(query); err != nil {
			panic(err)
		}
	}
}

func main() {
	db, err := vittassql.Open("pgx", os.Getenv("DATABASE_URL"))
	if err != nil {
		panic(err)
	}
	migrate(db)
	orderService := &orders.Service{Pricing: &orders.Pricing{}}
	pricing := orderService.Pricing
	repository := &users.Repository{DB: db}
	shelf := &catalog.Service{}
	bills := &billing.Service{DB: db}

	r := vittaschi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Get("/version", func(w http.ResponseWriter, r *http.Request) { respond.JSON(w, 200, "2") }) //v2
	r.Get("/health", func(w http.ResponseWriter, r *http.Request) { respond.JSON(w, 200, "ok") })
	h := &api.Handlers{Orders: orderService, Pricing: pricing, Users: repository, Catalog: shelf, Billing: bills}
	r.Post("/orders", h.CreateOrder)
	r.Post("/cart/preview", h.Preview)
	r.Post("/installments", h.Installments)
	r.Get("/orders/{id}", h.FindOrder)
	r.Post("/orders/{id}/cancel", h.CancelOrder)
	r.Post("/orders/{id}/ship", h.ShipOrder)
	r.Get("/orders/{id}/tracking", h.Track)
	r.Post("/users", h.CreateUser)
	r.Get("/users/{id}", h.FindUser)
	r.Get("/users/{id}/coupons", h.Coupons)
	r.Post("/settings", h.Settings)
	r.Get("/stock", h.Stock)
	r.Get("/recommendations", h.Recommendations)
	r.Get("/home", h.Home)
	r.Get("/images/{name}", h.Image)
	r.Get("/accounts/{id}/page", h.Page)
	r.Get("/me/wishlist", func(w http.ResponseWriter, r *http.Request) {
		respond.JSON(w, 200, map[string]any{"owner": sessionOf(r).UserID, "items": []int{}})
	})
	r.Get("/me/reviews", func(w http.ResponseWriter, r *http.Request) {
		respond.JSON(w, 200, map[string]any{"author": sessionOf(r).UserID, "reviews": []int{}})
	})
	r.Get("/slow", h.Slow)
	r.Post("/transfers", h.Transfer)
	r.Post("/transfers/schedule", h.Schedule)
	r.Get("/fee/{currency}", h.Fee)
	r.Get("/quote/{room}", h.Quote)
	r.Get("/compare/{room}", h.Compare)
	r.Post("/move", h.Move)
	r.Get("/limit/{phone}", h.Limit)
	r.Get("/profile/{id}", h.Profile)
	r.Get("/invoices/{id}", h.Invoice)
	r.Get("/customers/{id}", h.Customer)
	r.Get("/export/csv", h.ExportCSV)
	r.Get("/export/pdf", h.ExportPDF)
	r.Get("/average", h.Average)
	r.Post("/deposit", h.Deposit)
	r.Get("/notify/{id}", h.Notify)
	r.Get("/receipt/{id}", h.Receipt)
	r.Get("/time", h.Time)
	r.Get("/expiry/{date}", h.Expiry)
	if err := http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), r); err != nil {
		panic(err)
	}
}
