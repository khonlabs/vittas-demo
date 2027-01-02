package orders

import (
	"context"
	"fmt"

	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

type Coupon struct {
	Code string
	Rate float64
}

var coupons = map[string]*Coupon{"WELCOME": {Code: "WELCOME", Rate: 0.1}}

const vat = 0.07 //v2

type Pricing struct{}

func (p *Pricing) VAT(total float64) float64 { return total * vat } //v2

func (p *Pricing) ApplyCoupon(ctx context.Context, total float64, code string) (float64, error) {
	defer vittas.Trace(&ctx, nil)()
	coupon := coupons[code]
	return total * (1 - coupon.Rate), nil
}

var fees = map[string]float64{"THB": 0, "EUR": 0.02}

func (p *Pricing) Fee(ctx context.Context, currency string) (fee float64, err error) {
	defer vittas.Trace(&ctx, &err)()
	fee, ok := fees[currency]
	if !ok {
		return 0, fmt.Errorf("unsupported currency %s", currency)
	}
	return fee, nil
}

var steps = []int{3, 6, 12}

func (p *Pricing) Installment(ctx context.Context, months int) int {
	defer vittas.Trace(&ctx, nil)()
	digits := months / 6
	return steps[digits]
}
