package respond

import (
	"encoding/json"
	"net/http"

	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

func JSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// Error is how every handler answers what went wrong
func Error(w http.ResponseWriter, r *http.Request, err error) {
	vittas.RecordError(r.Context(), err)
	JSON(w, http.StatusInternalServerError, map[string]string{"error": "Something went wrong"})
}
