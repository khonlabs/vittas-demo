package main

import (
	"os"
	"time"

	"github.com/gin-gonic/gin"
)

func requireUser(c *gin.Context) {
	time.Sleep(2 * time.Millisecond)
	c.Next()
}

func findOrder(c *gin.Context) {
	time.Sleep(20 * time.Millisecond)
	c.JSON(200, gin.H{"id": c.Param("id")})
}

// The test makes main.go from the code of the Connect page, and calls this from there
func serve(r *gin.Engine) {
	r.GET("/orders/:id", requireUser, findOrder)
	r.Run(":" + os.Getenv("PORT"))
}
