package core

import (
	"encoding/json"
	"errors"
	"reflect"
	"regexp"
	"strings"
)

// Enough to see what is wrong, even when every item of a long list is
const maxFields = 20

// What github.com/go-playground/validator says about one field
type fieldError interface {
	Namespace() string
	Tag() string
}

// The declared fields that a validator did not accept and the rules they broke, such as `Amount: required`.
// Never the value, and not the message either, because it can contain the value.
func invalidFields(err error) string {
	var problems []string
	for _, cause := range causes(err) {
		problems = append(problems, problemsIn(cause)...)
	}
	return strings.Join(problems[:min(len(problems), maxFields)], "\n")
}

func problemsIn(err error) (problems []string) {
	var wrongType *json.UnmarshalTypeError
	if errors.As(err, &wrongType) && err == error(wrongType) {
		return []string{describeProblem(wrongType.Field, "Expected "+jsonType(wrongType.Type))}
	}
	list := reflect.ValueOf(err)
	if list.Kind() != reflect.Slice {
		return nil
	}
	for index := range list.Len() {
		switch problem := list.Index(index).Interface().(type) {
		case fieldError:
			// The first part is the name of the struct
			_, field, _ := strings.Cut(problem.Namespace(), ".")
			problems = append(problems, describeProblem(field, problem.Tag()))
		case error:
			// Gin has one error for each item when the body is a list
			problems = append(problems, problemsIn(problem)...)
		}
	}
	return problems
}

// Positions in a list and keys of a map are not names of fields
var key = regexp.MustCompile(`\[[^\]]*\]`)

func describeProblem(field, rule string) string {
	field = key.ReplaceAllString(field, ".*")
	if field == "" {
		return rule
	}
	return field + ": " + rule
}

func jsonType(kind reflect.Type) string {
	for kind.Kind() == reflect.Pointer {
		kind = kind.Elem()
	}
	switch kind.Kind() {
	case reflect.Bool:
		return "boolean"
	case reflect.String:
		return "string"
	case reflect.Slice, reflect.Array:
		return "array"
	case reflect.Struct, reflect.Map, reflect.Interface:
		return "object"
	default:
		return "number"
	}
}
