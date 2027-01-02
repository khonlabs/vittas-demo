package users

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings" //v2

	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

type Repository struct{ DB *sql.DB }

func normalize(email string) string { return strings.ToLower(email) } //v2

func (r *Repository) Create(ctx context.Context, email string) (id string, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = r.DB.QueryRowContext(ctx, "INSERT INTO go_users (email) VALUES ($1) RETURNING id", email).Scan(&id) //v1
	err = r.DB.QueryRowContext(ctx, "INSERT INTO go_users (email) VALUES ($1) RETURNING id", normalize(email)).Scan(&id) //v2
	return id, err
}

func (r *Repository) Find(ctx context.Context, id string) (email string, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = r.DB.QueryRowContext(ctx, "SELECT email FROM go_users WHERE id = $1", id).Scan(&email)
	return email, err
}

func (r *Repository) Coupons(ctx context.Context, id string) (code string, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = r.DB.QueryRowContext(ctx, "SELECT code FROM go_user_coupons WHERE user_id = $1", id).Scan(&code)
	return code, err
}

func (r *Repository) Customer(ctx context.Context, id string) (email string, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = r.DB.QueryRowContext(ctx, "SELECT email FROM go_customers WHERE id = $1", id).Scan(&email)
	return email, err
}

func (r *Repository) Profile(ctx context.Context, id string) (name string, err error) {
	defer vittas.Trace(&ctx, &err)()
	if err := r.DB.QueryRowContext(ctx, "SELECT name FROM go_profiles WHERE id = $1", id).Scan(&name); err != nil {
		return "", fmt.Errorf("load profile %s: %w", id, err)
	}
	return name, nil
}

type Settings struct {
	Theme string `json:"theme"`
}

func (r *Repository) ParseSettings(ctx context.Context, raw string) (settings Settings, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = json.Unmarshal([]byte(raw), &settings)
	return settings, err
}
