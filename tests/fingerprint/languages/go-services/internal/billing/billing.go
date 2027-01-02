package billing

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

type Service struct{ DB *sql.DB }

func (s *Service) Refund(ctx context.Context, amount int) error { return nil } //v2

func (s *Service) debit(ctx context.Context, balance, amount int) (err error) {
	defer vittas.Trace(&ctx, &err)()
	if amount > balance {
		return fmt.Errorf("balance %d is less than %d", balance, amount)
	}
	return nil
}

func (s *Service) Transfer(ctx context.Context, balance, amount int) error {
	return s.debit(ctx, balance, amount)
}

func (s *Service) Schedule(ctx context.Context, balance, amount int) error {
	return s.debit(ctx, balance, amount)
}

func (s *Service) Limit(ctx context.Context, phone string) (err error) {
	defer vittas.Trace(&ctx, &err)()
	return fmt.Errorf("daily limit reached for %s", phone)
}

func (s *Service) Invoice(ctx context.Context, id string) (total int, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = s.DB.QueryRowContext(ctx, "SELECT total FROM go_invoices WHERE id = $1", id).Scan(&total)
	return total, err
}

func (s *Service) Average(ctx context.Context, amounts []int) int {
	defer vittas.Trace(&ctx, nil)()
	sum := 0
	for _, amount := range amounts {
		sum += amount
	}
	return sum / len(amounts)
}

func (s *Service) Deposit(ctx context.Context, amount int) (err error) {
	defer vittas.Trace(&ctx, &err)()
	_, err = s.DB.ExecContext(ctx, "INSERT INTO go_deposits (amount) VALUES ($1::numeric(8, 2))", amount)
	return err
}

func (s *Service) Notify(ctx context.Context, id string) (err error) {
	defer vittas.Trace(&ctx, &err)()
	attempts := 3
	return fmt.Errorf("gave up after %d attempts: mailbox of user %s is full", attempts, id)
}

func (s *Service) Receipt(ctx context.Context, values map[string]any) float64 {
	defer vittas.Trace(&ctx, nil)()
	return values["rate"].(float64) * 1.07
}
