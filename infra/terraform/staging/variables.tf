# Copyright 2024 VoteChain Contributors
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
#
# Input variables for the VoteChain staging environment. (#267)

# ── General ──────────────────────────────────────────────────────────────────

variable "aws_region" {
  description = "AWS region in which all resources are created."
  type        = string
  default     = "us-east-1"

  validation {
    condition     = length(trimspace(var.aws_region)) > 0 && can(regex("^[a-z]{2}-[a-z]+-[0-9]$", var.aws_region))
    error_message = "aws_region must be a non-empty AWS region identifier such as us-east-1."
  }
}

variable "environment" {
  description = "Environment label applied to all resources."
  type        = string
  default     = "staging"

  validation {
    condition     = length(trimspace(var.environment)) > 0 && contains(["staging", "dev", "prod"], var.environment)
    error_message = "environment must be one of: staging, dev, prod."
  }
}

# ── Networking ────────────────────────────────────────────────────────────────

variable "vpc_cidr" {
  description = "CIDR block for the staging VPC."
  type        = string
  default     = "10.10.0.0/16"

  validation {
    condition     = length(trimspace(var.vpc_cidr)) > 0 && can(cidrhost(var.vpc_cidr, 0))
    error_message = "vpc_cidr must be a non-empty, valid IPv4 CIDR block (e.g. 10.10.0.0/16)."
  }
}

variable "public_subnet_cidrs" {
  description = "CIDR blocks for public subnets (one per AZ)."
  type        = list(string)
  default     = ["10.10.1.0/24", "10.10.2.0/24"]

  validation {
    condition     = length(var.public_subnet_cidrs) > 0 && alltrue([for c in var.public_subnet_cidrs : length(trimspace(c)) > 0 && can(cidrhost(c, 0))])
    error_message = "public_subnet_cidrs must be a non-empty list of valid IPv4 CIDR blocks."
  }
}

variable "private_subnet_cidrs" {
  description = "CIDR blocks for private subnets (one per AZ)."
  type        = list(string)
  default     = ["10.10.11.0/24", "10.10.12.0/24"]

  validation {
    condition     = length(var.private_subnet_cidrs) > 0 && alltrue([for c in var.private_subnet_cidrs : length(trimspace(c)) > 0 && can(cidrhost(c, 0))])
    error_message = "private_subnet_cidrs must be a non-empty list of valid IPv4 CIDR blocks."
  }
}

variable "availability_zones" {
  description = "Availability zones for subnet placement."
  type        = list(string)
  default     = ["us-east-1a", "us-east-1b"]

  validation {
    condition     = length(var.availability_zones) > 0 && alltrue([for az in var.availability_zones : length(trimspace(az)) > 0])
    error_message = "availability_zones must be a non-empty list of non-empty availability zone names."
  }
}

# ── Compute ───────────────────────────────────────────────────────────────────

variable "instance_type" {
  description = "EC2 instance type for the staging backend."
  type        = string
  default     = "t3.small"

  validation {
    condition     = contains(["t3.micro", "t3.small", "t3.medium"], var.instance_type)
    error_message = "instance_type must be one of: t3.micro, t3.small, t3.medium."
  }
}

variable "ami_id" {
  description = "AMI ID for the staging backend instance (Amazon Linux 2023)."
  type        = string
  # Override in terraform.tfvars or via TF_VAR_ami_id
  default     = "ami-0c02fb55956c7d316" # us-east-1 Amazon Linux 2023
}

variable "key_name" {
  description = "EC2 key pair name for SSH access to the staging instance."
  type        = string
  default     = "votechain-staging"
}

# ── DNS ───────────────────────────────────────────────────────────────────────

variable "route53_zone_id" {
  description = "Route53 hosted zone ID for DNS records."
  type        = string
  default     = ""

  validation {
    condition     = var.route53_zone_id == "" || can(regex("^Z[0-9A-Z]{1,32}$", var.route53_zone_id))
    error_message = "route53_zone_id must be empty or a valid Route53 hosted zone ID (e.g. Z0123456789ABCDEFGHIJ)."
  }
}

variable "staging_domain" {
  description = "Fully-qualified domain name for the staging environment."
  type        = string
  default     = "staging.votechain.example.com"

  validation {
    condition     = length(trimspace(var.staging_domain)) > 0 && can(regex("^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\\.)+[a-zA-Z]{2,}$", var.staging_domain))
    error_message = "staging_domain must be a non-empty, valid fully-qualified hostname (e.g. staging.votechain.example.com)."
  }
}

# ── Backend service ───────────────────────────────────────────────────────────

variable "backend_port" {
  description = "Port the VoteChain backend listens on."
  type        = number
  default     = 3000

  validation {
    condition     = var.backend_port >= 1 && var.backend_port <= 65535 && floor(var.backend_port) == var.backend_port
    error_message = "backend_port must be an integer between 1 and 65535."
  }
}

variable "health_check_path" {
  description = "HTTP path used by the ALB health check."
  type        = string
  default     = "/health"
}
