package main

import (
	"database/sql"
	"net/http"
	"os"

	"github.com/gin-gonic/gin"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasgin"
	"github.com/khonlabs/vittas-poc/sdks/go/vittassql"

	"shop/internal/billing"
	"shop/internal/catalog"
	"shop/internal/orders"
	"shop/internal/users"
)

type Session struct{ UserID string }

func sessionOf(c *gin.Context) *Session { return nil }

// Gin has one middleware at the end that answers errors
func answerErrors(c *gin.Context) {
	c.Next()
	if len(c.Errors) > 0 {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Something went wrong"})
	}
}

func answer(c *gin.Context, value any, err error) {
	if err != nil {
		c.Error(err)
		return
	}
	c.JSON(200, value)
}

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

	r := gin.New()
	r.Use(gin.Recovery())
	vittasgin.Use(r)
	r.Use(answerErrors)
	r.GET("/version", func(c *gin.Context) { c.String(200, "2") }) //v2
	r.GET("/health", func(c *gin.Context) { c.String(200, "ok") })
	h := &handlers{orderService, pricing, repository, shelf, bills}
	r.POST("/orders", h.createOrder)
	r.POST("/cart/preview", h.preview)
	r.POST("/installments", h.installments)
	r.GET("/orders/:id", h.findOrder)
	r.POST("/orders/:id/cancel", h.cancelOrder)
	r.POST("/orders/:id/ship", h.shipOrder)
	r.GET("/orders/:id/tracking", h.track)
	r.POST("/users", h.createUser)
	r.GET("/users/:id", h.findUser)
	r.GET("/users/:id/coupons", h.coupons)
	r.POST("/settings", h.settings)
	r.GET("/stock", h.stock)
	r.GET("/recommendations", h.recommendations)
	r.GET("/home", h.home)
	r.GET("/images/:name", h.image)
	r.GET("/accounts/:id/page", h.page)
	r.GET("/me/wishlist", func(c *gin.Context) {
		c.JSON(200, gin.H{"owner": sessionOf(c).UserID, "items": []int{}})
	})
	r.GET("/me/reviews", func(c *gin.Context) {
		c.JSON(200, gin.H{"author": sessionOf(c).UserID, "reviews": []int{}})
	})
	r.GET("/slow", h.slow)
	r.POST("/transfers", h.transfer)
	r.POST("/transfers/schedule", h.schedule)
	r.GET("/fee/:currency", h.fee)
	r.GET("/quote/:room", h.quote)
	r.GET("/compare/:room", h.compare)
	r.POST("/move", h.move)
	r.GET("/limit/:phone", h.limit)
	r.GET("/profile/:id", h.profile)
	r.GET("/invoices/:id", h.invoice)
	r.GET("/customers/:id", h.customer)
	r.GET("/export/csv", h.exportCSV)
	r.GET("/export/pdf", h.exportPDF)
	r.GET("/average", h.average)
	r.POST("/deposit", h.deposit)
	r.GET("/notify/:id", h.notify)
	r.GET("/receipt/:id", h.receipt)
	r.GET("/time", h.time)
	r.GET("/expiry/:date", h.expiry)
	if err := r.Run("127.0.0.1:" + os.Getenv("PORT")); err != nil {
		panic(err)
	}
}
