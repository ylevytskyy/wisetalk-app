{{/*
Expand the name of the chart.
*/}}
{{- define "wisetalk.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "wisetalk.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Chart label value.
*/}}
{{- define "wisetalk.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Common labels applied to all resources.
*/}}
{{- define "wisetalk.labels" -}}
helm.sh/chart: {{ include "wisetalk.chart" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: {{ include "wisetalk.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
{{- end -}}

{{/*
Selector labels for a specific WiseTalk service component.
Usage: include "wisetalk.componentSelectorLabels" (dict "root" $ "component" $name)
*/}}
{{- define "wisetalk.componentSelectorLabels" -}}
app.kubernetes.io/name: {{ include "wisetalk.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{/*
Resource name for a specific service component.
Usage: include "wisetalk.serviceName" (dict "root" $ "component" $name)
*/}}
{{- define "wisetalk.serviceName" -}}
{{- printf "%s-%s" (include "wisetalk.fullname" .root) .component | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Container image for a specific service component.
Usage: include "wisetalk.image" (dict "root" $ "component" $name)
*/}}
{{- define "wisetalk.image" -}}
{{- $img := .root.Values.image -}}
{{- $tag := default .root.Chart.AppVersion $img.tag -}}
{{- if $img.registry -}}
{{- printf "%s/%s-%s:%s" $img.registry $img.repositoryPrefix .component $tag -}}
{{- else -}}
{{- printf "%s-%s:%s" $img.repositoryPrefix .component $tag -}}
{{- end -}}
{{- end -}}
