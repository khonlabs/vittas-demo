package core

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
)

func examples(t *testing.T) (shared struct {
	OpenEndedTypes, OtherTypes []string
	Answers                    []struct {
		Name, Method, ContentType                 string
		StatusCode                                int
		HeadersMs, FirstPartMs, EndMs, AnsweredMs *float64
	}
}) {
	t.Helper()
	text, err := os.ReadFile("../../../open-ended.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(text, &shared); err != nil {
		t.Fatal(err)
	}
	return shared
}

func TestAnAnswerIsOpenEndedByItsContentType(t *testing.T) {
	shared := examples(t)
	for _, contentType := range shared.OpenEndedTypes {
		if !IsOpenEnded(contentType) {
			t.Errorf("%q goes on until someone ends it", contentType)
		}
	}
	for _, contentType := range shared.OtherTypes {
		if IsOpenEnded(contentType) {
			t.Errorf("%q has an end of its own", contentType)
		}
	}
}

func TestAnOpenEndedAnswerBeganLikeInEveryOtherLanguage(t *testing.T) {
	show := func(ms *float64) string {
		if ms == nil {
			return "nothing"
		}
		return fmt.Sprint(*ms)
	}
	for _, example := range examples(t).Answers {
		t.Run(example.Name, func(t *testing.T) {
			sent := timing{example.HeadersMs, example.FirstPartMs}
			got := answeredMs(example.Method, example.StatusCode, example.ContentType, sent, *example.EndMs)
			if show(got) != show(example.AnsweredMs) {
				t.Errorf("got %s, want %s", show(got), show(example.AnsweredMs))
			}
		})
	}
}
