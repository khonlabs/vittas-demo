package orders

import (
	"context"
	"errors" //v2
	"fmt"
	"os"

	"github.com/khonlabs/vittas-poc/sdks/go/vittas"

	"shop/internal/httpclient"
)

type Order struct {
	SKU      string  `json:"sku"`
	Quantity int     `json:"quantity"`
	Price    float64 `json:"price"`
	Coupon   string  `json:"coupon"`
}

var ErrLocked = errors.New("the cart is locked") //v2

type Service struct{ Pricing *Pricing }

func (s *Service) Create(ctx context.Context, order Order) (total float64, err error) {
	defer vittas.Trace(&ctx, &err)()
	total, err = s.Preview(ctx, order) //v1
	total, err = s.totalOf(ctx, order) //v2
	if err != nil {
		return 0, err
	}
	if err := s.reserve(ctx, order); err != nil {
		return 0, err
	}
	return total, nil
}

func (s *Service) totalOf(ctx context.Context, order Order) (float64, error) { //v2
	net, err := s.Preview(ctx, order) //v2
	return net + s.Pricing.VAT(net), err //v2
} //v2

func (s *Service) Preview(ctx context.Context, order Order) (float64, error) {
	total := order.Price * float64(order.Quantity)
	if order.Coupon == "" {
		return total, nil
	}
	return s.Pricing.ApplyCoupon(ctx, total, order.Coupon)
}

const inStock = 10

func (s *Service) reserve(ctx context.Context, order Order) (err error) {
	defer vittas.Trace(&ctx, &err)()
	if order.Quantity > inStock {
		return fmt.Errorf("only %d left of %s", inStock, order.SKU)
	}
	return nil
}

func (s *Service) Find(ctx context.Context, id string) (order *Order, err error) {
	defer vittas.Trace(&ctx, &err)()
	return nil, fmt.Errorf("order %s not found", id)
}

func (s *Service) Cancel(ctx context.Context, id string) (err error) {
	defer vittas.Trace(&ctx, &err)()
	_, err = s.Find(ctx, id)
	return err
}

func (s *Service) Ship(ctx context.Context, id, state string) (err error) {
	defer vittas.Trace(&ctx, &err)()
	if state != "paid" {
		return fmt.Errorf("cannot ship an order that is %s", state)
	}
	return nil
}

func (s *Service) Track(ctx context.Context, id, status string) (found map[string]any, err error) {
	defer vittas.Trace(&ctx, &err)()
	err = httpclient.GetJSON(ctx, os.Getenv("UPSTREAM_URL")+"/"+status, &found)
	return found, err
}
