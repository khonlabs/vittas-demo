import { PYTHON_WHEEL, type PythonAdapter } from '@vitthas/semantics'
import type { GuideStep } from './step'

const CODE: Record<PythonAdapter, GuideStep> = {
  fastapi: {
    title: 'Wrap your app where you create it',
    note: 'For FastAPI 0.115 and later. To see the time spent in a service, put @trace from vitthas above it.',
    snippets: [
      {
        title: 'main.py',
        code: `from fastapi import FastAPI
from vitthas.fastapi import vitthas

app = vitthas(FastAPI())`,
      },
    ],
  },
  django: {
    title: 'Add this to your settings',
    note: 'For Django 5.2 and later, also with Django REST Framework or Django Ninja. To see the time spent in a service, put @trace from vitthas above it.',
    snippets: [
      {
        title: 'settings.py',
        code: `INSTALLED_APPS = [
    "vitthas.django",
    # Your apps
]`,
      },
    ],
  },
}

/** Asks for the file and not for a name, because anyone can take a name on PyPI that is only known here. */
export function pythonGuide(adapter: PythonAdapter, endpoint: string): GuideStep[] {
  const wheel = `${endpoint}/sdk/python/${PYTHON_WHEEL}`
  return [
    {
      title: 'Install the SDK',
      note: 'For Python 3.11 and later.',
      snippets: {
        uv: [{ title: 'Terminal', code: `uv add ${wheel}` }],
        pip: [
          { title: 'Terminal', code: `pip install ${wheel}` },
          { title: 'requirements.txt', code: `vitthas @ ${wheel}` },
        ],
        Poetry: [{ title: 'Terminal', code: `poetry add ${wheel}` }],
      },
    },
    CODE[adapter],
  ]
}
